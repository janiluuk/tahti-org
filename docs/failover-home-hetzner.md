# Home-primary failover — Hetzner HEL1 + Cloudflare DNS

Primary stays on home hardware (vimage, tahti.local MinIO, pi4 edge). When
power or uplink fails, **Hetzner Helsinki (HEL1)** runs a warm standby stack;
**Cloudflare is DNS-only** (health-check / record flip). No Cloudflare CDN,
R2, or Workers for media. GPU hosts (LocalAI / Forge) are out of scope: on
failover, media encode is CPU-only or paused.

Companion checklists: [`docs/todo/home-hetzner-failover.md`](todo/home-hetzner-failover.md).
Storage cutover prerequisites: player
[`cdn-tahti-local-migration.md`](../../tahti-player/docs/todo/cdn-tahti-local-migration.md)
and [`backup-audit-all-hosts.md`](../../tahti-player/docs/todo/backup-audit-all-hosts.md)
(sibling checkout). Strategy context: [`infra-strategy.md`](infra-strategy.md),
[`hosting-budget.md`](hosting-budget.md),
[`hosting-budget-home-2026-2027.md`](hosting-budget-home-2026-2027.md).

## Targets

| Metric | Target |
| ------ | ------ |
| Postgres RPO | ≤ 1 h (streaming replica preferred; else basebackup + WAL) |
| MinIO RPO | ≤ 24 h until continuous replication; then seconds–minutes |
| DNS failover RTO | 5–15 min after detection (manual confirm + script first) |
| Public URLs | Unchanged: `MINIO_PUBLIC_ENDPOINT=https://cdn.tahti.live` |

## Architecture

```
listeners ──► Cloudflare DNS
                 │ healthy home
                 ▼
              pi4 NPM ──► vimage (API, Postgres, Redis, workers)
                       └► tahti.local MinIO (+ nginx cache)
                              │ bucket replication / mc mirror
                              ▼
                         Hetzner MinIO (offsite + promote target)

                 │ home down (DNS flip)
                 ▼
              Hetzner Caddy ──► Hetzner API / Postgres (promoted) / Redis / CPU workers
                             └► Hetzner MinIO (promoted primary)
```

## Degraded mode on failover

| Surface | Behavior |
| ------- | -------- |
| Listen SPA, API, auth, library playback, covers | Up on Hetzner |
| Postgres writes | Up after promote |
| MinIO via `cdn.tahti.live` | Up after DNS + MinIO promote |
| Worker light / dist lanes | Up |
| Worker media / GPU-adjacent encode | Off or CPU-only queue; backlog OK |
| Live RTMP/Icecast + Liquidsoap fleet | Paused or minimal until home returns |
| Discord radio bot, Centrifugo | Best-effort if compose fits; else offline |

## Cost sheet (GPU excluded)

Verify live HEL1 quotes before ordering. Prices aligned with
[`hosting-budget.md`](hosting-budget.md).

### Monthly standby (paid while home is healthy)

| Line | Spec | ~€/mo |
| ---- | ---- | ----- |
| Hetzner AX52 | API, Postgres replica, Redis, CPU workers | 68 |
| Hetzner AX41-NVMe | MinIO object DR + Caddy edge | 43 |
| Cloudflare DNS | Free; Pro only if paid health checks are required | 0–20 |
| Traffic over 20 TB/server included | Standby mirror + drills ≪ included | ~0 |
| **Standby subtotal** | | **~€111–131/mo (~€1.3–1.6k/yr)** |

Home electricity / UPS / disks remain as in
[`hosting-budget-home-2026-2027.md`](hosting-budget-home-2026-2027.md)
(~€2.98k/yr without this DR line). Do **not** budget LocalAI/Forge GPU boxes
for DR.

When object growth outgrows AX41 disks (~1.7 TB/yr content math from the home
budget), add a Hetzner Storage Box (~€3–10/mo for a few TB) rather than a GPU
host.

### Failover-month add-ons

| Line | Note | Rough |
| ---- | ---- | ----- |
| Hetzner egress overage | €1/TB after included transfer | e.g. 5 TB → €5 |
| Ops time | Promote DB, flip DNS, drain uploads, failback | human |

**vs full Hetzner-primary Y1 (~€2,868/yr):** this keeps home primary and adds
~€1.3–1.6k/yr for warm failover instead of relocating the primary into the DC.

## Storage redundancy (three copies)

1. **Primary:** tahti.local MinIO (after CDN migration cutover).
2. **LAN warm standby:** vimage MinIO via bucket replication.
3. **Offsite:** Hetzner MinIO (or Storage Box + `mc mirror`) — replaces the
   never-provisioned `tahti-dr` UpCloud/B2 placeholder.

`MIRROR_BUCKETS` / replication **must** include the app bucket `tahti` (not
only empty `audio` / `covers` / `recordings`). Assert with
`scripts/assert-minio-dr.sh`. On failover, promote Hetzner MinIO and reverse
replication after home recovers.

Restic offsite repo #3 (see player backup audit) points at the same Hetzner
endpoint so class A/B backups leave the house when vimage6 is down.

## DNS (Cloudflare)

- Production A/AAAA for `api.`, `beta.`, `cdn.`, and apex stay on the home IP
  while healthy.
- Document a secondary set aimed at the Hetzner floating IP (or Cloudflare
  Load Balancing / monitored records once drills succeed).
- Health: HTTPS to home API `/health` (or Prometheus blackbox). Prefer
  **manual confirm + scripted flip** until one successful quarterly drill;
  then automate.
- TTL 60–120 s on failover-critical names.
- Cloudflare is **not** an origin for media and is **not** a CDN for
  `cdn.tahti.live`.

## Compute (Hetzner)

- Compose overlay or `STACK_ROLE=dr`: Caddy, API, web static, Postgres
  (replica), Redis, worker **without** GPU/`media-gpu` profile, MinIO.
- Age-encrypted copy of `stack.env` / secrets in the ops path — never only on
  vimage.
- On promote: switch `DATABASE_URL` / `MINIO_ENDPOINT`; keep
  `MINIO_PUBLIC_ENDPOINT=https://cdn.tahti.live`.

## Postgres promote / failback

1. Confirm home writer is unreachable (fencing: stop home API or revoke WAN
   routes if the house comes back mid-failover).
2. Promote Hetzner replica (or restore from latest basebackup + WAL).
3. Point Hetzner API at the promoted DB; flip Cloudflare DNS.
4. Reject home as writer until re-base: after home power returns, rebuild home
   as a replica of Hetzner (or resync MinIO + pg_basebackup), then schedule a
   failback window and reverse DNS.

## Phased order (no Hetzner spend until storage is healthy)

1. Unblock local MinIO (Phase 0 remount; include `tahti` in mirrors).
2. Cut over MinIO to tahti.local (CDN migration Phases 1–4).
3. Provision HEL1 AX52 + AX41; Docker; empty MinIO + Postgres replica; no
   public DNS yet.
4. Seed MinIO + DB; `assert-minio-dr.sh`; restic offsite to Hetzner.
5. DNS dry-run on `dr-api.…` only; full flip in a scheduled drill.
6. Quarterly power-loss drill: simulate home down → flip → listen + one
   upload → failback.
