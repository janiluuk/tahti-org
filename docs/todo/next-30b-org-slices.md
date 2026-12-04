# Next 30b slices (tahti-org side)

**Status:** partial

Org half of `tahti-player/docs/todo/next-30b-batch-2026-12.md`.

## Built

- [x] `openapi-zod-route-gap-audit` — `apps/api/src/lib/openapi-route-gaps.ts` + `pnpm --filter @tahti/api openapi:gap-audit`
- [x] `openapi-zod-one-route` — `openApiBody` on all `/api/me/posts` write routes (+ `posts-openapi.test.ts`)
- [x] `vitest-shared-testcontext` — `apps/api/src/test/test-context.ts` (`withArtistApi`); posts OpenAPI test uses it
- [x] `private-hls-signed-get-spike` — `docs/technical/private-hls-signed-get-spike.md`
- [x] `exclude-yaniho-from-charts` — `PUBLIC_RANKING_EXCLUDED_USERNAMES` shared with Selects; top-lists + loved + admin buckets filter it
- [x] `support-contact-openapi-body` — `openApiBody(SupportContactSchema)` on `POST /api/support/contact`
- [x] `soundcloud-profile-import` — `GET /api/me/soundcloud/by-username` (merged #1179; OpenAPI release 2026-12-04-9)
- [x] `openapi-zod-uploads-prepare` — `openApiBody(PrepareUploadSchema, 'PrepareUploadBody')` on main; `prepare-openapi.test.ts` on `feat/next-30b-openapi`
- [x] `openapi-zod-listen-heartbeat` — already on main (`openApiBody` + `handlerValidatedBody`)
- [x] `vitest-testcontext-second-consumer` — `prepare-openapi.test.ts` uses `withArtistApi`

## Left

- [ ] `openapi-public-spec-gap-triage` — ~280 source gaps remain (mostly admin); triage intentional vs fix
- [ ] `private-hls-secure-link-prototype` — signer + stream-settings + `/internal/hls-auth` + Caddy sketch; left: enable forward_auth + m3u8 rewrite + Go live check
- [ ] `csrf-report-mode-prod-enable` — ops
- [ ] `listen-event-retention-design` / MinIO prod asserts — see player map
