# Deploy checklist (OPS-002)

Production rolls must apply schema changes **before** API/worker/web replicas start serving traffic.

## Order of operations

1. **Build and push images** — `make build TAG=<sha> && make push TAG=<sha>`
2. **Migrate database** — `tahti-ops deploy migrate` (see below)
3. **Deploy stack** — `make deploy TAG=<sha>`
4. **Smoke** — `curl -sf https://tahti.live/health` and one authenticated dashboard path

## Database migrations

CI and local tests use `prisma db push` (`db:migrate:test`). Production uses **`prisma migrate deploy`** (`db:migrate`).

```bash
# Manager node — DATABASE_URL must target **postgres:5432** directly (not PgBouncer)
export DATABASE_URL='postgresql://tahti:…@postgres:5432/tahti'
tahti-ops deploy migrate

# Or run inside the API image about to be deployed
TAG=<sha> REGISTRY=registry.tahti.live tahti-ops deploy migrate --image
```

`make deploy` runs migrations automatically when `DATABASE_URL` is set:

```bash
DATABASE_URL='postgresql://…' make deploy TAG=<sha>
```

## Production logging and stack watchdog

`scripts/deploy_prod.sh` defaults to `infra/docker-compose.local-logs.yml`
(json-file). The Loki Docker logging driver on a dead vimage6 host has left
the whole stack in `Created` (api/stream 502 via openresty). Opt into Loki
only with `TAHTI_LOKI_LOGS=1` when `http://192.168.2.105:3100/ready` answers.

Deploy refuses green until postgres/redis/minio/pgbouncer/api are **running**
and `http://127.0.0.1:15011/health` succeeds.

Cron on vimage (`/etc/cron.d/tahti-stack-ensure`) runs
`scripts/ensure_prod_stack.sh` every minute — if critical containers are
missing/Created/Exited or the API fails health, it `compose up`s with local
logs. Log: `/var/log/tahti-stack-ensure.log`.

## Rollback

`make rollback` reverts service images only. Schema rollbacks require a planned migration or restore from backup — see `ops/RUNBOOK.md`.

## CI releases and automatic deploys

```mermaid
flowchart LR
    M["merge to main"] --> CI["ci.yml<br/>all checks pass"]
    CI --> R["GitHub release<br/>YYYY-MM-DD-buildnr<br/>+ openapi.json / openapi.public.json"]
    CI --> P["deploy-production.yml<br/>runs scripts/deploy_prod.sh"]
    T["git tag v*.*.*"] --> D["deploy.yml<br/>Swarm deploy (dormant)"]
```

| Workflow | Trigger | What it does |
| --- | --- | --- |
| [`ci.yml`](../.github/workflows/ci.yml) | Push to `main` | Checks, then a GitHub release tagged `YYYY-MM-DD-buildnr` (UTC date + daily increment, e.g. `2026-06-03-1`) with `openapi.json` (full) and `openapi.public.json` |
| [`deploy-production.yml`](../.github/workflows/deploy-production.yml) | CI success on `main`, or manual dispatch | Deploys the stack to production with `scripts/deploy_prod.sh` |
| [`deploy.yml`](../.github/workflows/deploy.yml) | `v*.*.*` tag | Semver Swarm production deploy (manual approval). Dormant: production goes through `deploy-production.yml`. |

Preview the next release tag locally: `tahti-ops release tag`.
