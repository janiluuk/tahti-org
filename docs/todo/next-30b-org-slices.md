# Next 30b slices (tahti-org side)

**Status:** partial

Org half of `tahti-player/docs/todo/next-30b-batch-2026-12.md`. Branch `feat/next-30b-slices`.

## Built on this branch

- [x] `openapi-zod-route-gap-audit` — `apps/api/src/lib/openapi-route-gaps.ts` + `pnpm --filter @tahti/api openapi:gap-audit`
- [x] `openapi-zod-one-route` — `openApiBody` on all `/api/me/posts` write routes (+ `posts-openapi.test.ts`)
- [x] `vitest-shared-testcontext` — `apps/api/src/test/test-context.ts` (`withArtistApi`); posts OpenAPI test uses it
- [x] `private-hls-signed-get-spike` — `docs/technical/private-hls-signed-get-spike.md`
- [x] `exclude-yaniho-from-charts` — `PUBLIC_RANKING_EXCLUDED_USERNAMES` shared with Selects; top-lists + loved + admin buckets filter it
- [x] `support-contact-openapi-body` — `openApiBody(SupportContactSchema)` on `POST /api/support/contact`
- [x] `soundcloud-profile-import` — `GET /api/me/soundcloud/by-username` resolves a handle (e.g. yani-ho) to downloadable tracks

## Left (player map)

See player `next-30b-batch-2026-12.md` for the remaining slices and org follow-ups (retention worker, more OpenAPI routes, etc.).
