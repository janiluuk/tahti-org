# Testing (API / monorepo)

## Prerequisites

**Node.js 24+** (see root `.nvmrc` / `.node-version`). With nvm: `nvm install && nvm use`.

```bash
docker compose -f infra/docker-compose.dev.yml up postgres redis -d
pnpm install --frozen-lockfile
pnpm --filter @tahti/db db:generate
```

Then apply the schema and run the gates:

```bash
pnpm --filter @tahti/db db:migrate:test   # prisma db push + prisma/raw-sql/lower-tags.sql
pnpm format && pnpm ci:check && pnpm test
```

Bash e2e against a running dev API (`:3001`):

```bash
API_URL=http://localhost:3001 pnpm test:e2e
SEED_JOURNEY_FIXTURES=1 DATABASE_URL=postgres://tahti:tahti_dev@localhost:5432/tahti \
  API_URL=http://localhost:3001 pnpm test:e2e:journeys
```

For full stack + journey fixtures: `./scripts/stack-up.sh --seed` (API `:15011`). The stack has no web UI; the app is the tahti-player SPA (`infra/docker-compose.tahti-web.yml`, `:17778`).

E2E seed data comes from one entry point, `apps/api/scripts/seed-e2e.ts`, with one module per scenario under `apps/api/scripts/e2e-seed/`:

```bash
cd apps/api
pnpm seed:e2e --list                      # scenario table
pnpm seed:e2e screenshots                 # persona journeys + screenshot fixtures
pnpm seed:e2e reset-fresh                 # fresh-artist account back to no channel
```

`scripts/seed-e2e-screenshots.ts` and `scripts/reset-e2e-fresh.ts` still work and run the same scenarios.

## Commands

| Command                      | What it runs                                                           |
| ---------------------------- | ---------------------------------------------------------------------- |
| `pnpm ci:check`              | Lint, format, typecheck, Tor exit list freshness                       |
| `pnpm test`                  | Vitest (single worker; needs Postgres)                                 |
| `pnpm test:coverage`         | Vitest with the V8 coverage report (same Postgres/Redis prerequisites) |
| `pnpm smoke`                 | Local CI gate + stack health (`scripts/unified-smoke.sh`)              |
| `pnpm smoke:prod`            | Above + production HTTP checks on `app.tahti.live`                     |
| `pnpm smoke:all`             | Prod + e2e bash journeys (stack must be up; `--seed` fixtures)         |
| `pnpm test:e2e:journeys:all` | Vital-flows + user-journeys + Vitest `persona-journeys.test.ts`        |

For a concurrent public HLS smoke test, run `pnpm test:load:hls` (or pass a
manifest URL, listener count, and requests per listener to
`tahti-ops load channel`, which wraps `scripts/channel-load-test.sh`). The harness reports HTTP success rate and
request latency; it does not require authentication.

Other scripts: `pnpm tor-exit:check`, `tahti-ops stack status`, persona-specific `pnpm test:e2e:journeys:*`.

**Journey map** (routes, APIs, scripts): [`user-flows.md`](user-flows.md).

### E2E persona journeys (4 categories)

`tests/e2e/` is organized into 4 category directories matching the product's
actual roles — **anonymous** (no login), **listener** (verified/member,
no channel), **artist** (channel owner), **admin** (board console). The checks
are API-only. The Playwright journeys and screenshot scripts that drove the
removed Next.js client (`apps/web`) were retired on 2026-12-02; browser
coverage of the UI lives with the tahti-player SPA.

Persona API-only checks (bash, no browser): `tests/e2e/{anonymous,listener,artist,admin}/*.sh`,
run together via `bash tests/e2e/user-journeys.sh` or individually via
`pnpm test:e2e:journeys:<category>`.

### Vitest journey suites

Under `apps/api/src/routes/journeys/`:

- `persona-journeys.test.ts` — listener, artist studio, member governance, director admin, ops health
- `vital-flows.test.ts` — onboarding, fan subs, catalog gates, live broadcast, governance vote
- `public-surfaces-journey.test.ts` — home/discover stats + channels, radio, venues, status
- `tahti-radio-journey.test.ts` — Tahti Radio channel, chat tokens, announcements, member relay
- `tahti-radio-live-show-journey.test.ts` — rotation track → live 1 min → announcement → show continues

### Smoke script flags

```bash
tahti-ops stack smoke --unified         # Phase 0–1 (ci:check + local stack)
tahti-ops stack smoke --unified --prod  # + production HTTP checks
tahti-ops stack smoke --unified --e2e   # + vital-flows.sh + user-journeys.sh
tahti-ops stack smoke --unified --all --seed # prod + e2e with fixture seed
```

## Coverage expectations

Vitest is the primary regression gate (~300+ `*.test.ts` files). Before merging
API/route work:

| Area                                                | Must have                                                     |
| --------------------------------------------------- | ------------------------------------------------------------- |
| Money (Stripe membership, fan-subs, ledger, grants) | Colocated route/lib tests + `packages/ledger`                 |
| Ingest / broadcast cap / internal webhooks          | `internal/*.test.ts`, shared `broadcast-cap`                  |
| Downloads / engagement units / fraud                | `downloads/`, `engagement/`, ledger fraud-scan                |
| Public moderation (`POST /api/v1/reports`)          | Covered in `admin/content-reports.test.ts`                    |
| New public or authed route tree                     | Colocated `*.test.ts` **or** extend an existing journey suite |

Run coverage locally (API package):

```bash
pnpm --filter @tahti/api exec vitest run --coverage
```

The root `pnpm test:coverage` command runs the same report across the workspace.
Coverage thresholds remain a follow-up until Testcontainers isolates database
state per worker; enabling a hard threshold before that would make the result
depend on suite ordering.

Target (not yet a CI gate): lines/functions/branches/statements **≥ 45%** on
included `src/**`. Pure helpers in `packages/shared` and `packages/ledger`
should stay near-complete for grant and playback logic. Enabling hard Vitest
`thresholds` in CI is tracked under future-improvements / PLAT testing backlog.

Incomplete manual/MVP matrix items (Mixxx path, load test, etc.) are tracked in
[`remaining-work.md`](./remaining-work.md).

## Test data isolation

- Prefer `cleanupUsersByEmailPrefix(prisma, 'my-prefix-')` for artist fixtures.
- Use `allocateMemberNumber(prisma)` instead of hard-coded `memberNumber` bands (PLAT-012).
- Vitest (`apps/api`): each worker runs against its own database. `src/test/global-setup.ts` snapshots `DATABASE_URL`'s database into `<db>_tpl` before any test connects, each worker clones `<db>_w<VITEST_POOL_ID>` from it on first use (`src/test/worker-db.ts`), and teardown drops them. Nothing else may be connected to the base database when the run starts (Postgres refuses to copy it); stop a dev API on it or set `TAHTI_TEST_DB_PER_WORKER=0` to go back to one shared database with files run one at a time. Redis is still shared between workers.
- CI applies schema with `db push`, then baselines `_prisma_migrations` via `migrate resolve --applied` when `prisma/migrations/` exists; deploy uses `migrate deploy`.

## Failure triage

| Symptom                    | Likely fix                                                                                   |
| -------------------------- | -------------------------------------------------------------------------------------------- |
| API exits on start         | Check API Dockerfile includes all workspace packages (e.g. `@tahti/revelator`)               |
| Chat 404 on `/radio`       | Run `apps/api/scripts/seed-tahti-radio.ts` or `./scripts/stack-up.sh --seed`                 |
| Vitest DB errors           | Start Postgres or full stack; run `DATABASE_URL=... pnpm --filter @tahti/db db:migrate:test` |
| `/radio` old UI on prod    | Rebuild `web` service; app is at `app.tahti.live`, not `tahti.live`                          |
| Chat join E2E fails        | Viewer token must not skip join UI; rebuild web after `chat-panel.tsx` changes               |
| Signup form vs beta closed | Set `SIGNUP_OPEN=true` in stack env                                                          |
