# Tahti monitoring on vimage6

Prometheus + Grafana on **192.168.2.105** (`vimage6`) scrape the **lab stack on vimage** (`192.168.2.100`) and public `*.tahti.live` endpoints.

## Deploy

```bash
./ops/monitoring/vimage6/deploy.sh
```

Installs / updates:

| Asset                                                               | Purpose                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Tahti — infrastructure & services** (`uid: tahti-infrastructure`) | Host UP, CPU, memory, disk, network, disk I/O, Tahti containers, lab + public probes, SMTP                                                                                                                                                                                                                                                 |
| **Tahti vital services** (`uid: tahti-vital-services`)              | API health, dependencies, blackbox probes                                                                                                                                                                                                                                                                                                  |
| **Tahti — lab overview** (`uid: tahti-overview`)                    | App metrics, users, Stripe counters, storage/R2 budget, tracks, releases, registrations today, Giggi active gigs                                                                                                                                                                                                                           |
| **Vimage — Docker & OS metrics** (`uid: vimage-docker-os-metrics`)  | Per-container CPU/memory/network/disk I/O and host uptime/load/temp, hardcoded to the `vimage` host only. Adapted from the Grafana.com "Docker and OS Metrics for Raspberry Pi" dashboard (#15120); static JSON, not generated — edit `vimage-docker-os-metrics.json` directly.                                                            |
| **Tahti — logs** (`uid: tahti-logs`)                                | Loki log reader for the stack containers plus every container on tahti-local and vimage7 (`job="tahti"`, `host` label): service picker and regex search, log volume and errors per service, error lines, watchdog/importer lines (ffmpeg watchdog, dead-air shutdowns, stuck-transcode sweeps, news/event imports), all logs. Static JSON. |
| Blackbox exporter `:9115`                                           | HTTP/TCP probes                                                                                                                                                                                                                                                                                                                            |
| Mail exporter `:9275`                                               | Contact-inbox counts (`mail_inbox_unseen/total{mailbox="hello@…"/"support@…"}` via doveadm, cron every 5 min)                                                                                                                                                                                                                              |
| Prometheus jobs                                                     | `tahti_api_metrics`, `tahti_blackbox`, `tahti_blackbox_public`, `tahti_blackbox_tcp`, `tahti_mail_metrics`                                                                                                                                                                                                                                 |
| Alert rules                                                         | Postgres backup age (WARN >26h, critical >48h); events import failing 3 runs in a row; vimage or tahti-local down 5m; MinIO probe failing 5m; a MinIO/backup disk over 85% full                                                                                                                                                            |

The deploy script **replaces** the managed Prometheus snippet on each run (marker `tahti-vital-services`).

## Lab stack ports (vimage)

| Service              | Port    | Probe                                   |
| -------------------- | ------- | --------------------------------------- |
| API                  | `15011` | `/health`, `/metrics`, `/api/v1/status` |
| Web (tahti-beta-web) | `15180` | `/`                                     |
| Website              | `8090`  | `/health`                               |
| Centrifugo           | `18000` | `/health`                               |
| MinIO                | `19000` | `/minio/health/live`                    |
| Orchestrator         | `15003` | `/health`                               |
| Icecast              | `18100` | `/status-json.xsl`                      |

## Public probes (blackbox from vimage6)

`https://api.tahti.live/health`, `app`, `tahti.live`, `chat`, `webmail`, `grafana`, and TCP `mail.tahti.live:587`.

## Host metrics

Existing Prometheus jobs on vimage6 already scrape **node_exporter**, **cAdvisor**, and **docker-catalog** on:

`vimage`, `vimage2`–`vimage5`, `vimage6`, `vimage7`, `tahti-local` (tahti.local), `pi4`, `pi5`, `web`

The infrastructure dashboard surfaces CPU, load, memory, disk free/used, disk I/O, and network for all of these.

## Grafana

Open Grafana on vimage6 (`http://192.168.2.105:3000`, `https://grafana.tahti.live`, or `https://monitor.dudeisland.eu`) → **Dashboards** → **Tahti — infrastructure & services**.

Datasource UID `P501B54A0D5548634` must match the local Prometheus datasource.

Regenerate the infrastructure dashboard JSON after editing the generator:

```bash
python3 ops/monitoring/vimage6/generate-tahti-infrastructure-dashboard.py
```

## Logs from remote hosts

vimage's `alloy` service ships the stack's logs to Loki. tahti.local and
vimage7 run their own `alloy` (in `infra/docker-compose.minio-remote.yml` and
`infra/docker-compose.worker-remote.yml`, config
`infra/stack/alloy-remote-docker-logs.alloy`) with `host=tahti-local` or
`host=vimage7`, so the logs dashboard and the admin Logs page cover them.
The same hosts run a `dozzle-agent` for logs.tahti.live (Dozzle on vimage,
`DOZZLE_REMOTE_AGENT`). Dozzle only connects to agents at startup: if a remote
host was down when Dozzle started, restart Dozzle on vimage once the host is
back.

## tahti.local exporters

node-exporter (`:9100`), cAdvisor (`:8081`) and docker-catalog (`:9096`) run as
plain containers on tahti.local. Docker's data root there is
`/mnt/fast/docker`, so cAdvisor needs that path mounted, and its image health
check probes `:8080`, so it needs its own:

```bash
docker run -d --name cadvisor --restart unless-stopped --network host --privileged \
  --device /dev/kmsg -v /:/rootfs:ro -v /var/run:/var/run:ro -v /sys:/sys:ro \
  -v /mnt/fast/docker:/mnt/fast/docker:ro -v /dev/disk:/dev/disk:ro \
  --health-cmd "wget -q --tries=1 --spider http://localhost:8081/healthz || exit 1" \
  gcr.io/cadvisor/cadvisor:latest --port=8081 --docker_only=true
```

## Alertmanager

`monitoring-alertmanager` (host network, `127.0.0.1:9093`) delivers every
Prometheus alert by mail to **ops@tahti.live** through the mail server on the
same host (`127.0.0.1:25`; the Docker network is trusted for relay). Config:
[`alertmanager.yml`](alertmanager.yml) → `/opt/monitoring/alertmanager/config/`.
Service block in `/opt/monitoring/docker-compose.yml`:

```yaml
  alertmanager:
    image: prom/alertmanager:latest
    container_name: monitoring-alertmanager
    restart: unless-stopped
    network_mode: host
    user: "0"
    volumes:
      - ${MONITORING_ROOT:-/opt/monitoring}/alertmanager/config:/etc/alertmanager:ro
      - ${MONITORING_ROOT:-/opt/monitoring}/alertmanager/data:/alertmanager
    command:
      - --config.file=/etc/alertmanager/alertmanager.yml
      - --storage.path=/alertmanager
      - --web.listen-address=127.0.0.1:9093
```

`prometheus.yml` points at it with `alerting.alertmanagers[].static_configs[].targets: ["127.0.0.1:9093"]`.

