# Tahti Upptime (M11)

Self-hosted status page using [Upptime](https://github.com/upptime/upptime). Monitors the same surfaces as Grafana blackbox on vimage6; see [`../monitoring/vimage6/README.md`](../monitoring/vimage6/README.md).

## Monitored endpoints

| Monitor | URL | Expected |
|---------|-----|----------|
| API status | `{API_URL}/api/v1/status` | HTTP 200, JSON `status: ok` |
| API liveness | `{API_URL}/health` | HTTP 200 |
| Web app | `{APP_URL}/` | HTTP 200 |
| Transparency | `{APP_URL}/transparency` | HTTP 200 |
| Status page | `{APP_URL}/status` | HTTP 200 |

Set `API_URL` (e.g. `https://api.tahti.live`) and `APP_URL` (e.g. `https://app.tahti.live`) in your Upptime repo secrets or fork config.

## Quick start (fork Upptime template)

1. **Probe production** (optional): `./ops/upptime/bootstrap.sh`
2. Fork [upptime/upptime](https://github.com/upptime/upptime) or use the template on your org.
3. Copy [`upptime.config.example.yml`](./upptime.config.example.yml) into the fork as `.upptimerc.yml` (or merge `sites` into your config).
4. Set GitHub Actions secrets: `API_URL`, `APP_URL` if using env substitution in CI.
5. Enable GitHub Pages on the Upptime repo for the public status site (`status.tahti.live`).
6. Web app links to the status page from `/`, `/transparency`, and `/transparency/methodology` (override with `STATUS_PAGE_URL` on web).

## API contract

`GET /api/v1/status` returns **503** when a critical dependency is down (Postgres). Upptime should treat only **200** as up. Response shape:

```json
{
  "status": "ok",
  "checks": { "postgres": { "state": "up", "critical": true }, ... }
}
```

## Related

- **Interim monitor** (until Upptime fork is live): [`.github/workflows/status-monitor.yml`](../../.github/workflows/status-monitor.yml) + [`scripts/status-monitor.sh`](../../scripts/status-monitor.sh) (`tahti-ops stack status`). Set repo variable `STATUS_MONITOR_ENABLED=true` and optional `STATUS_API_URL` / `STATUS_APP_URL`.
- Backup age alerts: `tahti-ops backup status` (cron + exit codes)
- Prometheus: `ops/monitoring/vimage6/`
