# Next 40 slices (tahti-org side)

**Status:** partial

Org half of `tahti-player/docs/todo/next-40-batch-2026-12.md`. Branch `feat/next-40-slices`.

## Built on this branch

- [x] `host-only-cookie-prod-default`: default is host-only everywhere; stale `.tahti.live` cookies expired on sign-in and logout; compose default `host`.
- [x] `csrf-report-mode-playbook`: rollout playbook, Loki query, gate and rollback in `docs/technical/csrf-and-session-cookies.md`.
- [x] `collection-mgmt-items-take-cap`: 2,000-item cap on owner and board management views.
- [x] `pattern-threshold-env-defaults`: `PATTERN_*` env vars through `readPatternThresholds`, wired in compose and `stack.env.example`.
- [x] `worker-cron-manifest`: already existed (`WORKER_CRON_JOBS` in `@tahti/shared`, `apps/worker/src/cron-manifest.ts`).
- [x] `export-csv-admin-helper`: `sendCsvText` next to `sendCsv`; the ledger export uses it.
- [x] `yaniho-hearthis-artwork-refetch`: `apps/api/scripts/yaniho-hearthis-artwork-refetch.ts` (dry run by default, `--apply` writes).
- [x] `image-originals-cors-assert`: `scripts/assert-minio-cors.sh` (`tahti-ops check minio-cors`).
- [x] `minio-dr-alias-assert`, `minio-mirror-health-check`: `scripts/assert-minio-dr.sh` (`tahti-ops check minio-dr`).
- [x] `streaming-architecture-live-audit`: doc-vs-repo table appended to `docs/technical/streaming-architecture.md` (code and config read; a real broadcast check stays an ops task).
- [x] `peaks-row-backfill-ops-wrap`: `peaks-gap-audit.mjs` wrapped as `tahti-ops recover peaks` (player repo).

## Left

- [ ] `listen-event-retention-worker`: windows are settled in DECISIONS; the sweep needs a design pass because `Download` rows feed engagement units and grants.
- [x] `yaniho-remaining-title-clean-script`: `apps/api/scripts/yaniho-remaining-title-clean.ts` (dry-run default; prod run still open)
- [x] `image-originals-multi-slot-cleanup`: worker `image-originals-cleanup` + `IMAGE_ORIGINALS_MULTI_SLOT` (default dry-run)
- [x] `backdrop-unused-originals-sweep`: worker `backdrop-originals-sweep` + `BACKDROP_ORIGINALS_SWEEP` (default dry-run)
- [x] `vitest-shared-testcontext`, `openapi-zod-one-route`, `openapi-zod-route-gap-audit`: shipped on `feat/next-30b-slices`.
- [x] `redis-connection-singleton`, `member-number-allocation-centralise`, `party-chat-slow-mode-ship`: shipped on earlier next-30/40 work.
- [x] `private-hls-signed-get-spike`: spike doc on `feat/next-30b-slices` (`docs/technical/private-hls-signed-get-spike.md`).
- [ ] `e2e-screenshot-capture-spa`, `e2e-screenshot-atlas-html`: need the SPA e2e ports first.
- [ ] Run `scripts/assert-minio-dr.sh` and `scripts/assert-minio-cors.sh` on the production host and record the result.
- [ ] Production: before the host-only cookie default deploys, tell artists that `<slug>.tahti.live` pages ask for a sign-in once.
