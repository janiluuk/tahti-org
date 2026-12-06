# Home-primary failover via Hetzner + Cloudflare DNS

**Status:** open

Runbook and costs: [`docs/failover-home-hetzner.md`](../failover-home-hetzner.md),
[`docs/running-costs.md`](../running-costs.md). Diagrams:
[`ops/ARCHITECTURE.md`](../../ops/ARCHITECTURE.md).

## Prereqs (do not buy Hetzner until these are healthy)

1. MinIO Phase 0 remount + `tahti` in `MIRROR_BUCKETS` (player
   `cdn-tahti-local-migration.md`).
2. Cut over MinIO primary to tahti.local (CDN migration Phases 1–4).
3. LAN replica vimage ← tahti.local (Phase 5); offsite target becomes Hetzner
   (not UpCloud/`tahti-dr` placeholder).
4. Restic offsite repo #3 → same Hetzner endpoint (player
   `backup-audit-all-hosts.md`).

## Phases

### A — Document (this PR / session)

- [x] `docs/failover-home-hetzner.md`
- [x] `docs/running-costs.md`
- [x] Graphs in `ops/ARCHITECTURE.md`
- [x] Links from `infra-strategy.md`, home hosting budget, `docs/README.md`,
      `AGENTS.md`
- [x] `MIRROR_BUCKETS` includes `tahti`; `assert-minio-dr.sh` requires it
- [~] Phase 0 on vimage: mounts hardened, local `tahti` mirror + tahti.local
      seed running (2026-12-06); wait for count match before HEL1 spend

### B — Provision HEL1 (ops spend)

- [ ] Order AX52 + AX41 in HEL1; floating IP; firewall (SSH + 80/443 only from
      Cloudflare / admin).
- [ ] Docker + compose `STACK_ROLE=dr` (Caddy, API, web static, Postgres
      replica, Redis, CPU worker, MinIO). No `media-gpu` profile.
- [ ] Age-encrypted `stack.env` copy off vimage.

### C — Replicate

- [ ] Seed MinIO (`tahti` + related buckets); `assert-minio-dr.sh`.
- [ ] Postgres streaming replica or hourly basebackup + WAL.
- [ ] Restic copy to Hetzner; dead-man's switch ping.

### D — DNS drill

- [ ] Low-TTL `dr-api.…` via Cloudflare → Hetzner; smoke listen + health.
- [ ] Scripted flip (manual confirm) for `api` / `beta` / `cdn` / apex.
- [ ] Quarterly power-loss drill + failback written into RUNBOOK.

## Leftovers

- Automate health-check flip only after one successful drill.
- Storage Box if AX41 disks fill (~1.7 TB/yr growth).
