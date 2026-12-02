# Tahti operations runbook

Procedures for deploy, rollback, and disaster recovery. Config and application code
live in Git; this document covers **data** recovery (Postgres, MinIO).

## Prerequisites

- SSH access to the manager node (`DEPLOY_SSH_PRIVATE_KEY` in CI)
- `mc` alias configured for `registry.tahti.live` and backup bucket (see `scripts/backup.sh`)
- Docker Swarm stack name: `tahti` (production) or `tahti-staging`
- Production secrets: [`ops/secrets-management.md`](secrets-management.md)
- `tahti-ops` (tahti-player `packages/tahti-ops`, run as `pnpm tahti-ops …` there).
  Each command runs the matching file in this repo's `scripts/` with
  `TAHTI_ORG_ROOT` pointing at the checkout (`/srv/tahti` on the manager);
  `tahti-ops <command> --help` names the script, for a host without tahti-player.
  Recovery: `tahti-ops recover radio|transcodes|bullmq|media`, and
  `tahti-ops backup snapshot` before any destructive database change.
- Operator docs: [`ARCHITECTURE.md`](ARCHITECTURE.md), [`BACKUP.md`](BACKUP.md), [`EMAIL.md`](EMAIL.md)

## Deploy and rollback

Production (vimage, single-host Compose stack) deploys via
[`.github/workflows/deploy-production.yml`](../.github/workflows/deploy-production.yml)
on push to `main`, which runs `scripts/deploy_prod.sh`. `deploy.yml`'s tag-triggered
Swarm pipeline targets a separate staging/production Swarm cluster that is not the
currently deployed infrastructure.

**Rollback a single service** (production Swarm):

```bash
docker service rollback tahti_api
docker service rollback tahti_web
# repeat for worker-media, worker-light, chat, orchestrator, website
```

**Lab Compose stack** (ports 3010/3011):

```bash
TAHTI_ORG_ROOT=/srv/tahti TAG=<git-sha> tahti-ops stack up
```

## Database migrations

The stack's `db-push` service (despite its historical name) runs
`prisma migrate deploy` on every deploy/stack-up as of
`infra/docker-compose.stack.yml`'s migration fix — it replays the actual
migration SQL files in `packages/db/prisma/migrations/`, including any
hand-written data statements, instead of only diffing schema shape the way
`prisma db push` does. `db push` was used from the 2026-09-11 migration
squash onward specifically to avoid a one-time baseline step (see
`docs/todo/HISTORY.md`'s "2026-09-11 — squash-db-migrations.md" entry) — but
it silently skips any data-only statement in a migration file (e.g. the
`UPDATE ... WHERE slug = 'tahti-radio'` backfill in
`20260915150000_channel_kind`, which never ran in production even though the
column it added did land, since the schema _shape_ still matched).

**One-time baseline required before this reaches a database that was ever
built via `db push`** — production, and any local/lab dev database created
before this fix. Skipping this makes the next deploy/stack-up fail loudly at
the migration step (safe — it blocks `api` from starting rather than silently
losing data), not silently.

1. Apply any data-only migration statements that `db push` skipped, by hand.
   As of this fix, just the channelKind backfill:
   ```sql
   UPDATE "channel"."Channel" SET "channelKind" = 'RADIO' WHERE "slug" = 'tahti-radio';
   ```
   Check `git log -p -- packages/db/prisma/migrations` for `UPDATE`/`INSERT`
   statements in any migration merged after 2026-09-11 to confirm this is
   still the only one before you run this.
2. Find out what is actually missing before marking anything applied:
   ```bash
   pnpm --filter @tahti/db exec prisma migrate diff \
     --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma
   ```
   Use a direct Postgres URL (`@postgres:5432`, no `?pgbouncer=true`), like
   the `db-push` service. Every change the diff lists belongs to a migration
   whose SQL has **not** run. Do not resolve those; `migrate deploy` must run
   them in step 4.
3. Mark only the migrations whose schema is already live as applied
   (metadata only, it doesn't touch data or schema), in order. That includes a
   squash/init migration recorded as failed (`type ... already exists`):
   `resolve --applied` also clears a failed row.
   ```bash
   pnpm --filter @tahti/db exec prisma migrate resolve --applied <migration>
   ```
   Never loop over every folder blindly. On 2026-09-26 that would have
   recorded `20260923170000_collection_details` as done while production
   still lacked its columns (`GET /api/me/collections` returned 500).
4. Run `pnpm --filter @tahti/db db:migrate` (the same `prisma migrate deploy`
   that the `db-push` compose service and `scripts/db-migrate-deploy.sh` run).
   It should apply exactly the migrations left out in step 3. Then re-run the
   step 2 diff: it should print `No difference detected`. `migrate status`
   also lists pre-squash rows as "applied to the database but missing
   locally"; `migrate deploy` ignores those.

Verified against a throwaway Postgres before this fix shipped: all 7
migrations apply cleanly to an empty database via `migrate deploy` with zero
schema drift from `schema.prisma` (`prisma migrate diff` confirms), and the
baseline sequence above (`db push` → resolve each → `migrate deploy`)
correctly reports no pending migrations.

## Backup (unified script)

All backup operations use **`scripts/backup.sh`**:

| Command                        | Purpose                                                       |
| ------------------------------ | ------------------------------------------------------------- |
| `./scripts/backup.sh` or `all` | Postgres dump + MinIO DR mirror (daily cron)                  |
| `postgres`                     | `pg_dump` → `mc pipe tahti/backups/pg/YYYYMMDD-HHMMSS.sql.gz` |
| `minio`                        | Mirror `audio`, `covers`, `backups` to DR alias               |
| `restore-test`                 | Weekly restore to throwaway Postgres (Sunday cron)            |
| `status`                       | Print backup age; exit 1 if >26h, 2 if >48h (monitoring)      |

**Operator drill** (quarterly timed exercise):

```bash
chmod +x scripts/backup-drill.sh   # once after clone
sudo -E tahti-ops backup drill     # restore-test + status; logs to /var/log/tahti-backup-drill.log
```

Install host cron: `sudo -E tahti-ops backup crons` → `/etc/cron.d/tahti-backup`

Legacy wrappers (`backup-postgres.sh`, `backup-minio.sh`, `restore-test.sh`, `ops/backup-*.sh`) forward to `backup.sh`.

## Postgres backup and restore

Daily backups: `pg_dump` → `backups/pg/YYYYMMDD-HHMMSS.sql.gz` on the primary MinIO alias (`tahti`).
**Point-in-time recovery (PITR)** is not available with `pg_dump` alone — RPO is the last daily dump (~24h).
**pgBackRest** + WAL archiving remains deferred; use this procedure until then.

**Find the latest backup:**

```bash
mc ls tahti/backups/pg/ | tail -5
# or: tahti-ops backup status
```

**Restore to a throwaway database** (verify backup integrity — same as weekly cron):

```bash
tahti-ops backup restore-test
# log: /var/log/tahti-restore-test.log
# last result: /var/log/tahti-restore-test-last.txt
```

**Restore production Postgres** (maintenance window; **destructive** — overwrites `tahti` database):

1. Announce maintenance; export ledger row count for post-restore comparison:
   `curl -sf https://api.tahti.live/api/transparency/ytd | jq .`
2. Scale writers to zero (Swarm stack `tahti`):
   ```bash
   docker service scale \
     tahti_api=0 tahti_web=0 \
     tahti_worker-media=0 tahti_worker-dist=0 tahti_worker-light=0 tahti_worker-edge-log=0 \
     tahti_orchestrator=0 tahti_chat=0
   ```
3. Pick backup key from step 1, e.g. `pg/20260605-030012.sql.gz`.
4. Restore into the running Postgres service:
   ```bash
   mc cat tahti/backups/pg/<KEY> | gunzip \
     | docker exec -i "$(docker ps -qf name=tahti_postgres | head -1)" \
       psql -U tahti -d tahti -v ON_ERROR_STOP=1
   ```
5. Apply any migrations newer than the backup:
   ```bash
   cd /srv/tahti && set -a && . stack.env && set +a
   TAG=<deployed-tag> tahti-ops deploy migrate --image
   ```
6. Scale services back to desired replicas; smoke-test:
   ```bash
   curl -sf https://api.tahti.live/health
   curl -sf https://api.tahti.live/api/transparency/ytd | jq .
   ```
7. Run `tahti-ops backup restore-test` within 7 days to confirm pipeline still healthy.

## MinIO backup and restore

Daily mirror: `tahti-ops backup minio` mirrors `audio`, `covers`, and `backups` from alias **`tahti`**
to DR alias **`tahti-dr`** (UpCloud bucket). Configure both aliases on the manager (`mc alias set …`).

**Verify mirror counts** (included in `backup.sh minio` output; 1% tolerance):

```bash
mc ls --recursive tahti/audio/ | wc -l
mc ls --recursive tahti-dr/audio/ | wc -l
```

**Restore a single object or prefix** (e.g. one artist’s archive item):

```bash
# List keys under a channel prefix
mc ls tahti/audio/channels/<channelId>/
# Copy one object back from DR
mc cp tahti-dr/audio/channels/<channelId>/<file> tahti/audio/channels/<channelId>/<file>
```

**Restore an entire bucket from DR** (incident recovery — use only when primary MinIO data is lost):

1. Stop writers (same scale command as Postgres restore).
2. Confirm DR has expected object counts (`backup.sh minio` or manual `mc ls`).
3. Mirror DR → primary for affected buckets:
   ```bash
   mc mirror --overwrite tahti-dr/audio/ tahti/audio/
   mc mirror --overwrite tahti-dr/covers/ tahti/covers/
   ```
4. Bring services back; spot-check archive playback and release downloads.

**Full DR cutover** (primary site unavailable): promote **`tahti-dr`** as the read origin — see below.

## DR read-only cutover

Use when the primary VPS or MinIO volume is unavailable but UpCloud DR mirror is intact.

1. **Confirm DR data:** `mc ls tahti-dr/backups/pg/` and `tahti-ops backup status` on a host with DR alias.
2. **Postgres:** restore latest `pg/*.sql.gz` from `tahti-dr` into a promoted Postgres instance (UpCloud managed DB or fresh Swarm `postgres` service). Update `DATABASE_URL` in `stack.env`.
3. **Object storage:** point `MINIO_ENDPOINT` / public CDN at the DR bucket endpoint, or `mc mirror tahti-dr/…` to a new primary once hardware is rebuilt.
4. **Read-only mode** — set on API/worker env until primary is trusted again:
   - Disable uploads, live ingest, Stripe checkout (maintenance banner on web).
   - Scale `orchestrator`, `rtmp-ingest`, `icecast` to 0.
5. **DNS:** Caddy `stream.tahti.live` / API hostname → DR origin IP; keep TTL low during cutover.
6. **Post-incident:** restore-test within 7 days; document in incident log; rebuild primary and re-enable writes.

See also `docs/technical/journey-ops.md` (Journey 4 — backup drill).

## Docker disk cleanup (local stack host)

Docker Desktop's build cache and dangling images grow unbounded from repeated
local `docker compose build` runs and are never automatically reclaimed —
confirmed live 2026-09-11: build cache alone was 17.9GB with 0 active entries,
leaving only 6.7GB free on a 926GB disk. This is a Docker engine disk problem,
**not** app data — `stack_hls`/`stack_recordings`/`stack_archive_cache`/
`stack_minio` were all under 300MB combined at the same time.

- **Manual run:** `tahti-ops docker cleanup` — safe to run anytime;
  only prunes build cache and dangling images, never running containers,
  named volumes, or tagged images still in use.
- **Scheduled:** a `launchd` user agent
  (`~/Library/LaunchAgents/live.tahti.docker-disk-cleanup.plist`) runs it
  daily at 04:15 local time; log at `/tmp/tahti-docker-disk-cleanup.log`.
  Check status: `launchctl list | grep tahti`. This plist is host-local
  config, not tracked in the repo — recreate it from the script if this
  moves to a new host (`launchctl bootstrap gui/$(id -u) <plist>`).
- If disk pressure returns despite this running, check `docker system df -v`
  for which category grew (images/volumes/build cache) before assuming it's
  the same build-cache cause.

## Monitoring

- **Upptime** (public status page): [`ops/upptime/README.md`](upptime/README.md) — monitors `/api/v1/status` and `/health`.
- **Interim uptime GHA** (until Upptime fork): `.github/workflows/status-monitor.yml` — hourly when repo var `STATUS_MONITOR_ENABLED=true`; manual `tahti-ops stack status`.
- **Tor exit bundled list**: weekly `.github/workflows/tor-exit-sync.yml` opens a PR; worker `tor-exit-list-sync` updates Redis daily; CI runs `pnpm tor-exit:check`.
- **Newsletter bounces** (M13): `POST /api/webhooks/email/bounce` — Postmark bounce/spam or AWS SNS; header `X-Tahti-Webhook-Secret` must match `EMAIL_BOUNCE_WEBHOOK_SECRET` in `stack.env`. Hard bounces and complaints auto-unsubscribe.
- Backup age: `tahti-ops backup status` (env: `BACKUP_WARN_AGE_HOURS=26`, `BACKUP_PAGE_AGE_HOURS=48`).
  Also prints `minio_dr_postgres_backup_age_hours` when `DST_ALIAS` (default `tahti-dr`) is configured.
- Prometheus: `tahti_postgres_backup_age_hours` on `GET /metrics` (lists MinIO `backups/pg/` from API).
- Cron runs status check daily at 03:30 UTC after backup (see `install-crons.sh`).
- Weekly restore-test log: `/var/log/tahti-restore-test.log`
- Worker BullMQ crons: `apps/worker/src/cron-manifest.ts`

## Operator drills (quarterly)

| Drill             | Command / check                                                | Pass criteria                         |
| ----------------- | -------------------------------------------------------------- | ------------------------------------- |
| Backup freshness  | `tahti-ops backup status`                                   | exit 0; age &lt; 26h                  |
| Restore integrity | `tahti-ops backup restore-test`                             | log ends with `PASSED`; tables &gt; 0 |
| DR mirror         | `tahti-ops backup minio`                                    | DR object counts within 1% of primary |
| Metrics           | `curl -s localhost:3001/metrics \| grep tahti_postgres_backup` | gauge ≥ 0, not `-1`                   |

## Ingest failover env (STREAM-003 / STREAM-007)

Health-ranked ingest URLs on `GET /api/me/stream-settings` require comma-separated public host lists:

| Variable               | Service | Health probe                                                                       |
| ---------------------- | ------- | ---------------------------------------------------------------------------------- |
| `RTMP_INGEST_HOSTS`    | api     | `RTMP_INGEST_HEALTH_SCHEME` + port + `RTMP_INGEST_HEALTH_PATH` (default `/health`) |
| `ICECAST_INGEST_HOSTS` | api     | `{host}/status-json.xsl`                                                           |

Set on **api** only. Example production:

```bash
ICECAST_INGEST_HOSTS=https://icecast-a.tahti.live,https://icecast-b.tahti.live
RTMP_INGEST_HOSTS=ingest-a.tahti.live,ingest-b.tahti.live
```

Archive tracklist title lookup (STREAM-008): **AcoustID** chromaprint fallback on archive/live polling. **ACRCloud** is disabled until post-production (`ACRCLOUD_ENABLED=false`; no ingest audio samples).

**Secrets on manager** (AcoustID only for launch):

```bash
echo -n "$ACOUSTID_KEY" | docker secret create acoustid_api_key -
```

**Post-production ACRCloud** (when ready): create `acrcloud_access_key` / `acrcloud_access_secret`, set `ACRCLOUD_ENABLED=true` on **api**, `FINGERPRINT_SEND_AUDIO=1` on **orchestrator**, redeploy.

**Ingest replicas (prod Swarm):** label two nodes `ingest_id=a` and `ingest_id=b`; deploy `icecast`/`rtmp-ingest` on **a**, `icecast-b`/`rtmp-ingest-b` on **b**. DNS:

- `ingest.tahti.live`, `ingest-b.tahti.live` → RTMP (port 1935 on each node)
- `ingest-icecast.tahti.live`, `ingest-icecast-b.tahti.live` → Caddy → Icecast

Optional local failover profiles:

```bash
docker compose -f infra/docker-compose.stack.yml --profile icecast-failover up -d icecast-b
docker compose -f infra/docker-compose.stack.yml --profile rtmp-failover up -d rtmp-ingest-b
```

## Swagger `/docs` credentials (PLAT-005)

Production API reads basic-auth credentials from Docker secrets (`DOCS_USER_FILE`, `DOCS_PASS_FILE` in `docker-stack.yml`). Local dev defaults to `tahti` / `changeme`; production logs a warning if the password is still `changeme`.

**Create or rotate secrets on the Swarm manager:**

```bash
echo -n "tahti" | docker secret create docs_user -
openssl rand -base64 24 | docker secret create docs_pass -
# To rotate: docker secret rm docs_pass (after service update removes old ref)
docker service update --secret-rm docs_pass tahti_api
echo -n "$(openssl rand -base64 24)" | docker secret create docs_pass_v2 -
docker service update --secret-add docs_pass_v2 tahti_api
```

OpenAPI UI (ops, basic auth): `https://api.tahti.live/docs`

Public API docs (unauthenticated Scalar + OpenAPI JSON, regenerated on API deploy / CI main push):

- HTML: `https://api.tahti.live/api`
- Spec: `https://api.tahti.live/api/openapi.json`
- Release artifacts: `openapi.json` (full) + `openapi.public.json` (admin/internal omitted)

[Tahti Player beta](https://github.com/janiluuk/tahti-player) (`beta.tahti.live`)
proxies to the same production API, so those URLs apply there too.

## Mixcloud OAuth (M7 production)

1. Create a Mixcloud developer app; set redirect URI to `https://api.tahti.live/api/me/mixcloud/oauth/callback`.
2. Put **client ID** in `stack.env` as `MIXCLOUD_CLIENT_ID` (public; not a Docker secret).
3. Store **client secret** as Swarm secret `mixcloud_client_secret` (mounted as `MIXCLOUD_CLIENT_SECRET_FILE` on **api** and **worker-media**).
4. Redeploy stack; artists connect via Dashboard → Distribution → Mixcloud.

**Verify on manager:** `tahti-ops check mixcloud` or `pnpm prod:check-m7` (see also `pnpm prod:check-distribution` and `pnpm prod:readiness`).

Without `MIXCLOUD_CLIENT_ID`, OAuth and uploads stay in stub mode (CI/dev).

## Revelator DSP distribution (PLAT-056 production)

1. Obtain a Revelator white-label API key; store in board vault.
2. Create Swarm secret on the manager:
   ```bash
   echo -n "$REVELATOR_API_KEY" | docker secret create revelator_api_key -
   ```
3. Ensure **api** and **worker-dist** mount `revelator_api_key` (see `infra/docker-stack.yml` — redeploy after secret create).
4. Link an **ISRC registrar** account in the Revelator dashboard (required before first live track submission).
5. Review Revelator DPA/subprocessor terms (`/admin/settings/vendors`).

**Verify on manager:** `tahti-ops check revelator` or `pnpm prod:check-revelator`.

**Runtime status:** board users can check `/admin/settings/vendors` or `GET /api/admin/integrations` (live vs stub mode).

Without `revelator_api_key`, DSP submit and royalty sync stay in stub mode (CI/dev).
