# Tahti platform architecture

High-level topology for operators and developers. The Swarm file
[`infra/docker-stack.yml`](../infra/docker-stack.yml) describes the long-term
role layout; **today’s production** is `docker compose` on home hosts (vimage +
tahti.local MinIO + pi4 edge) with a Hetzner HEL1 warm standby. Failover detail
and cost: [`docs/failover-home-hetzner.md`](../docs/failover-home-hetzner.md),
[`docs/running-costs.md`](../docs/running-costs.md).

## Home-primary topology (current)

```mermaid
flowchart TB
  listeners[Listeners_artists]
  cfDns[Cloudflare_DNS]
  pi4[pi4_NPM_TLS]
  vimage[vimage_API_Postgres_Redis_workers]
  tahtiLocal[tahti_local_MinIO_cache]
  hz[Hetzner_HEL1_standby]

  listeners --> cfDns
  cfDns -->|healthy_home| pi4
  pi4 --> vimage
  pi4 --> tahtiLocal
  vimage -->|LAN_MINIO_ENDPOINT| tahtiLocal
  tahtiLocal -->|bucket_replication| hz
  vimage -->|pg_replica_or_WAL| hz
```

## Power-out failover (Cloudflare DNS flip)

Cloudflare is **DNS only** (no CDN/R2/Workers for media). GPU hosts stay home;
DR runs CPU workers only and pauses full live encode.

```mermaid
flowchart LR
  listeners[Listeners]
  cfDns[Cloudflare_DNS]
  homeEdge[pi4_NPM_home]
  homeCore[vimage_API_DB_Redis]
  homeMinio[tahti_local_MinIO]
  hzEdge[Hetzner_Caddy]
  hzCore[Hetzner_API_DB_Redis]
  hzMinio[Hetzner_MinIO]

  listeners --> cfDns
  cfDns -->|healthy_home| homeEdge
  homeEdge --> homeCore
  homeEdge --> homeMinio
  homeMinio -->|bucket_replication| hzMinio
  homeCore -->|pg_replica_or_backup| hzCore
  cfDns -->|home_down| hzEdge
  hzEdge --> hzCore
  hzEdge --> hzMinio
```

## Production topology (Swarm target)

```mermaid
flowchart TB
  subgraph internet [Internet]
    listeners[Listeners / artists]
    dns[DNS tahti.live]
  end

  subgraph edge [Edge node — Caddy]
    caddy[caddy]
    rtmp_a[rtmp-ingest]
    rtmp_b[rtmp-ingest-b]
    ice_a[icecast]
    ice_b[icecast-b]
  end

  subgraph internal [Internal overlay]
    web[web — Next.js]
    api[api — Fastify]
    chat_svc[chat — Centrifugo]
    orch[orchestrator — Liquidsoap]
    wm[worker-media]
    wd[worker-dist]
    wl[worker-light]
    wel[worker-edge-log]
    pg[(postgres)]
    redis[(redis)]
    minio[(minio)]
  end

  subgraph observability [Observability]
    prom[prometheus]
    graf[grafana]
  end

  listeners --> dns
  dns --> caddy
  caddy --> web
  caddy --> api
  caddy --> chat_svc
  listeners --> rtmp_a
  listeners --> rtmp_b
  listeners --> ice_a
  listeners --> ice_b

  web --> api
  api --> pg
  api --> redis
  api --> minio
  api --> chat_svc
  api --> orch
  wm --> pg
  wm --> redis
  wm --> minio
  wd --> pg
  wl --> pg
  wl --> redis
  orch --> minio
  orch --> ice_a
  orch --> ice_b
  prom --> api
  graf --> prom
```

## Live broadcast data flow

```mermaid
sequenceDiagram
  participant Artist as Artist encoder
  participant RTMP as rtmp-ingest / icecast
  participant Orch as orchestrator
  participant MinIO as MinIO
  participant API as api
  participant HLS as CDN / Caddy HLS

  Artist->>RTMP: RTMP or Icecast mount
  RTMP->>Orch: pull / relay
  Orch->>HLS: HLS segments
  Orch->>MinIO: recording + fingerprint samples
  Orch->>API: internal webhooks
  API->>MinIO: archive finalize
  HLS->>Artist: listeners play
```

## Backup & DR flow

Three object copies: tahti.local (primary) → vimage (LAN warm standby) →
Hetzner HEL1 (offsite / promote target). Postgres dumps stay on the LAN and
replicate offsite with restic / WAL. See
[`docs/failover-home-hetzner.md`](../docs/failover-home-hetzner.md).

```mermaid
flowchart LR
  pg[(postgres_vimage)] --> dump[backup.sh_postgres]
  dump --> localDump[tahti_local_or_disk]
  localDump --> resticOff[restic_copy_Hetzner]
  appBucket[(MinIO_tahti_bucket)] --> primary[tahti_local_MinIO]
  primary --> lanReplica[vimage_MinIO_standby]
  primary --> hzMinio[Hetzner_MinIO_offsite]
  restore[restore_test_weekly] --> pgThrow[(throwaway_DB)]
  localDump --> restore
```

## Networks

| Overlay    | Services                                                      | Exposure                      |
| ---------- | ------------------------------------------------------------- | ----------------------------- |
| `edge`     | caddy, rtmp-ingest*, icecast*                                 | Public via host ports / DNS   |
| `internal` | api, web, workers, postgres, redis, minio, orchestrator, chat | Private overlay only          |
| `ingest`   | ingest replicas                                               | Between edge and orchestrator |

## Stateful volumes

| Volume                             | Holds                                 |
| ---------------------------------- | ------------------------------------- |
| `postgres_data`                    | All application data                  |
| `minio_data`                       | Audio, covers, backup objects         |
| `redis_data`                       | Sessions, rate limits, Tor exit cache |
| `hls_shared` / `recordings_shared` | Live pipeline scratch (orchestrator)  |

## External dependencies

| Service               | Purpose                                 | Config                        |
| --------------------- | --------------------------------------- | ----------------------------- |
| Stripe                | Membership, fan-subs, distribution fees | Secrets + webhooks            |
| Mixcloud              | Archive distribution OAuth              | `MIXCLOUD_CLIENT_ID` + secret |
| Revelator             | DSP submission stub/live                | `revelator_api_key` secret    |
| SMTP / Postmark / SES | Auth mail + newsletters                 | [`EMAIL.md`](EMAIL.md)        |
| Hetzner HEL1          | Warm failover + MinIO/restic offsite    | [`failover-home-hetzner.md`](../docs/failover-home-hetzner.md) |
| Cloudflare            | DNS / DDNS only (not CDN for media)     | pi4 cloudflare-ddns           |

## Environments

| Env        | Compose / stack               | Ports / URL    |
| ---------- | ----------------------------- | -------------- |
| Local dev  | `docker compose` + `pnpm dev` | localhost      |
| Lab stack  | `scripts/stack-up.sh`         | 3010 / 3011    |
| Production | Home compose (vimage + tahti.local); Swarm file is target layout | `*.tahti.live` |
| DR standby | Hetzner HEL1 `STACK_ROLE=dr`  | same names via DNS flip |

## Related

- [`RUNBOOK.md`](RUNBOOK.md) — operational procedures
- [`docs/failover-home-hetzner.md`](../docs/failover-home-hetzner.md) — home → Hetzner failover
- [`docs/running-costs.md`](../docs/running-costs.md) — monthly / yearly running costs
- [`docs/technical/streaming-architecture.md`](../docs/technical/streaming-architecture.md) — ingest failover, fingerprints
- [`docs/scaling-node-distribution.md`](../docs/scaling-node-distribution.md) — horizontal scale notes
