# Next 50j org slices (2026-12-06)

**Status:** partial

Org half of player `docs/todo/next-50j-batch-2026-12.md` (`feat/next-50j-org`).

## Built

- [x] `org-public-cover-migrate-dry` — `apps/api/scripts/migrate-public-collection-covers.ts` (`pnpm --filter @tahti/api migrate:public-collection-covers`)
- [x] `org-public-cover-group-resolve` — group covers pass `isPublic`
- [x] `org-public-cover-embed-smartlink` — embed + smartlink select `isPublic`
- [x] `org-public-cover-subscriptions` — subscriptions + link-page pass `isPublic`
- [x] `org-etag-listen-gets` — weak ETag + If-None-Match on public-cache plugin
- [x] `org-openapi-gap-triage-batch` — see `docs/todo/openapi-gap-triage-50j.md`
- [x] `org-share-link-audit-log` — create/revoke audit + `GET …/shares/:shareId/events`
- [x] `org-private-hls-wire-docs` — enable checklist on private-hls spike doc
- [x] `signup-no-channel-api-guard` — register creates listener without channel

## Left (ops / live)

- Enable `MINIO_PUBLIC_COLLECTION_COVERS=1` + run migrate with `--apply` on prod
- CSRF report mode prod flip; private HLS `forward_auth` enable
