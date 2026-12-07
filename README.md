# Tahti.live

A nonprofit broadcasting platform owned and governed by its artist members. Tahti ry is a Finnish nonprofit association (yhdistys): no shareholders, no advertising, no exit. Members pay €40/year (or use the free tier), 90% of operating surplus goes back to artists as annual grants, and fan subscriptions go straight to the artist minus a 2% fee that rolls into the grant pool. Every artist member has a vote and the membership elects the board. Everything is [AGPL-3.0](https://www.gnu.org/licenses/agpl-3.0.en.html). This repo holds the API, worker, infra, ops and the org's constitution and strategy docs.

The three [constitutional rules](docs/CONSTITUTION.md):

1. This is for artists, not for corporate. Administration paid fairly. No profit motive.
2. Highest quality, useful, community-driven platform - by design.
3. The artist shines brightest. We don't rip off anyone in the chain.

## How it fits together

Tahti runs on owned hardware in Helsinki with UpCloud (Helsinki) as spillover and disaster recovery. There is **no third-party CDN**: `cdn.tahti.live` and `stream.tahti.live` are our own hostnames in front of MinIO. Decision and trade-offs: [`docs/infra-strategy.md`](docs/infra-strategy.md), [`docs/DECISIONS.md`](docs/DECISIONS.md).

```mermaid
flowchart LR
    Web["tahti-web SPA<br/>tahti.live, &lt;slug&gt;.tahti.live"]
    Desktop["Desktop app<br/>Tauri"]
    Encoders["Artist encoders<br/>OBS, Mixxx, butt"]
    Registry["tahti-registry<br/>plugin + theme catalog"]

    subgraph edge["Edge: TLS + reverse proxy"]
        Proxy["api. chat. stream. cdn.<br/>ingest-icecast.*"]
        AccessLog["HLS access log"]
    end

    subgraph ingest["Live ingest, A + B for failover"]
        RTMP["nginx-RTMP<br/>:1935"]
        Ice["Icecast"]
    end

    subgraph app["Application (this repo)"]
        API["API<br/>Fastify"]
        Chat["Centrifugo<br/>chat"]
        Orch["Orchestrator"]
        subgraph channel["Per live channel"]
            EdgeEnc["Edge encoder<br/>ffmpeg"]
            LS["Liquidsoap<br/>HLS packager"]
            Rec["Recorder"]
        end
    end

    subgraph workers["BullMQ workers"]
        direction TB
        WMedia["media<br/>HLS sync + prune"]
        WTranscode["transcode<br/>ffmpeg, peaks, stems"]
        WDist["dist<br/>Mixcloud, DSPs, imports"]
        WLight["light<br/>crons, mail, ledger, images"]
        WEdge["edge-log<br/>egress + listeners"]
    end

    subgraph data["State"]
        direction TB
        PG[("Postgres<br/>via PgBouncer")]
        Redis[("Redis<br/>queues, cache, counters")]
        MinIO[("MinIO<br/>audio, covers, WebP renditions,<br/>hls-live, recordings")]
        R2[("Cloudflare R2<br/>optional cold originals")]
    end

    DR[("UpCloud Helsinki<br/>daily MinIO + Postgres")]
    Obs["Prometheus, Grafana, Loki"]
    Ext["Stripe, Mixcloud,<br/>Revelator, SMTP"]

    Web --> Proxy
    Desktop --> Proxy
    Desktop -.-> Registry
    Encoders --> RTMP
    Encoders --> Ice

    Proxy --> API
    Proxy -->|"WebSocket"| Chat
    Proxy -->|"HLS, 2 s cache"| MinIO
    Proxy -->|"media, 1 day cache"| MinIO
    Proxy --> AccessLog
    AccessLog --> WEdge

    RTMP --> EdgeEnc
    Ice --> EdgeEnc
    EdgeEnc --> LS
    EdgeEnc --> Rec
    LS --> WMedia
    Rec --> MinIO
    Orch -->|"spawns"| channel

    API --> PG
    API --> Redis
    API -->|"presigned uploads"| MinIO
    API -->|"write-through"| R2
    API -->|"JWT"| Chat
    API --> Orch
    API --> Ext

    Redis --> workers
    workers --> MinIO
    workers --> PG
    WDist --> Ext
    WTranscode --> R2

    MinIO --> DR
    PG --> DR
    Obs -.-> app
```

The web client lives in [tahti-player](https://github.com/janiluuk/tahti-player) (`packages/tahti-web`) and serves every public host; `beta.tahti.live` redirects to `tahti.live`. Full system map: [tahti-player `docs/ARCHITECTURE.md`](https://github.com/janiluuk/tahti-player/blob/master/docs/ARCHITECTURE.md).

### Public hosts

| Host                              | Serves                                                                                            | Cache                 |
| --------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------- |
| `tahti.live`, `<slug>.tahti.live` | The tahti-web SPA (artist channels live on subdomains)                                            | Static assets         |
| `api.tahti.live`                  | Fastify API and OpenAPI reference; `/internal/*` is blocked at the edge                           | None                  |
| `chat.tahti.live`                 | Centrifugo WebSocket                                                                              | None                  |
| `stream.tahti.live`               | Live and archived HLS from the MinIO `hls-live` bucket, CORS open                                 | 2 s (`s-maxage` 10 s) |
| `cdn.tahti.live`                  | Archive audio, covers, waveforms and WebP renditions from MinIO, CORS and CORP open for Web Audio | 1 day                 |
| `ingest*.tahti.live`              | RTMP (raw TCP, DNS-level A/B failover) and Icecast over HTTPS                                     | None                  |

### Media delivery

- **Uploads** go straight to MinIO through presigned multipart URLs. The API never proxies audio bytes.
- **Images** are checked on upload (25 MB, pixel-count cap, must really be an image) and re-encoded to 256, 384, 640 and 1280 px WebP copies stored beside the original as `<key>.w<width>.webp` ([`packages/images`](packages/images)). Clients pick the size that fits; the `image-renditions-backfill` job fills in older images.
- **Audio** is transcoded asynchronously: uploads sit in `PROCESSING`, then flip to `READY`. Streaming copies are AAC and MP3 192 behind an HLS master playlist so the player picks per listener. Lossless originals can be written through to R2 (latest four versions per track) when configured.
- **Live HLS**: Liquidsoap writes segments to a local volume; `hls-minio-sync` mirrors them into MinIO `hls-live`, and `hls-live-prune` expires them. Private and preview broadcasts are hidden by not publishing the playlist URL, not by storage auth.
- **Listener numbers** come from the edge: `worker-edge-log` tails the HLS access log and keeps per-channel egress bytes, hashed unique listeners and country counts in Redis. Nothing is sent to a third party.
- **Spillover and DR**: UpCloud Helsinki holds the daily MinIO and Postgres copies and takes overflow if the home uplink saturates. Revisit the no-CDN decision at an AGM if bandwidth costs change.

### Workers and scaling

One worker image runs as several lanes (`--queues=<lane>`), so each kind of load scales on its own box ([`packages/shared/src/worker-job-lanes.ts`](packages/shared/src/worker-job-lanes.ts)):

| Lane        | Work                                                                        | Needs                                                |
| ----------- | --------------------------------------------------------------------------- | ---------------------------------------------------- |
| `transcode` | ffmpeg, editor peaks, stem separation, cloud imports                        | Redis, Postgres, MinIO (can run on a remote GPU box) |
| `media`     | Recording finalize, HLS sync and prune, sound fallback cache                | Local HLS and recordings volumes on the ingest host  |
| `dist`      | Mixcloud, Revelator, social posts, news and event imports                   | Outbound internet                                    |
| `light`     | Newsletters, ledger rollups, memberships, listening parties, image backfill | Postgres, Redis                                      |
| `edge-log`  | HLS access-log aggregation                                                  | The edge node's Caddy log                            |

A single `cron-runner` owns the repeatable-job schedule. Node roles, remote MinIO, transcode and Liquidsoap layouts: [`docs/scaling-node-distribution.md`](docs/scaling-node-distribution.md), [`docs/technical/streaming-architecture.md`](docs/technical/streaming-architecture.md), [`ops/ARCHITECTURE.md`](ops/ARCHITECTURE.md).

## Artist protection

The API enforces the identity and money protections members rely on:

- Only the channel owner publishes to their channel; credits link artists by username and never post to their page or feeds.
- `artistName` on a sound can't be another account's username or display name unless that artist is credited by profile (`lib/artist-name-claim.ts`, 400 `artist_name_claimed`).
- Security emails (`lib/security-email.ts`, copy in `@tahti/shared` `account-email-copy.ts`): new device from a new city or country (`lib/sign-in-notice.ts`, IP never stored), password, email, two-step sign-in, API tokens, and payout account created, enabled, paused or bank changed (`lib/payout-notice.ts`, Stripe Connect webhooks).
- Plays never pay out; grant units count downloads and real payments, and pattern flags only pause units with a board appeal.

## Quick start

Node.js 24+ (`nvm install && nvm use`), pnpm and Docker.

```bash
pnpm install --frozen-lockfile
docker compose -f infra/docker-compose.dev.yml up -d postgres redis
pnpm --filter @tahti/db db:generate
pnpm --filter @tahti/db db:migrate:test   # prisma db push
pnpm ci:check && pnpm test                 # lint, format, typecheck, Vitest

make stack-up                              # full stack in Docker, API on :15011 (--seed: ./scripts/stack-up.sh --seed)
```

Public API reference: [api.tahti.live](https://api.tahti.live/) (OpenAPI at `/api/openapi.json`).

## Docs

| Topic                                    | Doc                                                                                                        |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Mission, money, governance               | [`docs/about.md`](docs/about.md), [`docs/CONSTITUTION.md`](docs/CONSTITUTION.md)                           |
| What Tahti solves, area by area          | [`docs/product-overview.md`](docs/product-overview.md)                                                     |
| Screenshots                              | [`docs/screenshots.md`](docs/screenshots.md)                                                               |
| Decisions (settled)                      | [`docs/DECISIONS.md`](docs/DECISIONS.md)                                                                   |
| Numbers: model, budget, headline figures | [`docs/financial-model.md`](docs/financial-model.md), [`docs/budget-detailed.md`](docs/budget-detailed.md) |
| User guides                              | [`docs/guides/README.md`](docs/guides/README.md)                                                           |
| Testing and local setup                  | [`docs/testing.md`](docs/testing.md)                                                                       |
| API map                                  | [`docs/api/README.md`](docs/api/README.md)                                                                 |
| Deploys and CI releases                  | [`ops/DEPLOY.md`](ops/DEPLOY.md), [`ops/RUNBOOK.md`](ops/RUNBOOK.md)                                       |
| Agents                                   | [`AGENTS.md`](AGENTS.md), [`docs/AGENT.md`](docs/AGENT.md)                                                 |
| Everything else                          | [`docs/README.md`](docs/README.md)                                                                         |

## License

[AGPL-3.0](https://www.gnu.org/licenses/agpl-3.0.en.html). Artists keep full copyright over everything they upload and broadcast.
