# OpenAPI spec gaps: triage (2026-12-04)

Output of `pnpm --filter @tahti/api exec tsx scripts/openapi-route-gap-audit.ts --spec ../../openapi.public.json`
on `main` after Next 30b, sorted into what is intentional and what to fix.
The audit is read-only; this page is the plan for working through it.

## Numbers

| Gap                                    | Operations          | What it means                                                                                              |
| -------------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------- |
| `no-request-body`                      | 297                 | A write with no `requestBody` in the spec                                                                  |
| `no-tags`                              | 184                 | Missing from every tag group in the docs UI (141 under `/api/me`)                                          |
| `no-success-schema`                    | 160                 | A 2xx with no response schema (55 GET, 41 DELETE, 34 POST, 24 PATCH, 6 PUT)                                |
| Zod body never passed to `openApiBody` | 280 files × schemas | The handler checks a body the spec doesn't show (117 `me/`, 61 `admin/`, 27 `governance/`, 15 `releases/`) |

## Intentional (leave)

- **Bodyless actions (about 40 of the 297).** `POST` routes that act on the
  path alone: logout, token refresh, channel pause/resume/skip/previous,
  event publish/cancel, group join, retry. A missing `requestBody` is correct;
  they still need tags and a success schema.
- **`/api/og/*` and `/api/sitemap/*` without tags or success schemas.** They
  answer HTML or XML for crawlers and are not part of the client API.
- **`/api/webhooks/*`.** The body is the provider's (Stripe), read raw for
  signature checks; documenting it would only copy Stripe's docs.

## Fix, in this order

1. **Bodies the web app and `tahti` CLI send most** (`/api/me/*`, `/api/auth/*`,
   `/api/uploads/*`, listening). The generated `@tahti/api-client` types are
   only as good as these. Use `openApiBody(...)` on new routes; on existing
   ones add `...handlerValidatedBody` next to it (`apps/api/src/lib/handler-validated-body.ts`)
   so documenting a route never changes what it accepts or its 400 messages.
   Done so far: posts and post images (30b), support contact (30b),
   uploads prepare and complete, listen heartbeat and listen events (30c).
   2026-12-05: 50 `/api/me` writes (announcements through messages), then
   the remaining 50 (moderators through TOTP), then the last 33 outside
   Studio (admin add-ons, internal ingest, newsletter, releases, venues,
   reports, support). Every one uses `openApiBody` plus
   `handlerValidatedBody`, so Fastify does not replace the handler's Zod
   400s. The static Zod-body audit is now 0.
2. **Tags on `/api/me/*`.** One-line change per route; groups 141 operations in
   the docs UI.
3. **Success schemas on DELETE and PATCH** returning `{ ok: true }` or `204`:
   `openApiNoContentResponse()` or the shared ok schema.
4. **Admin bodies** last: only the board's own UI calls them.

## Re-running

```bash
pnpm --filter @tahti/api openapi:export
pnpm --filter @tahti/api exec tsx scripts/openapi-route-gap-audit.ts --spec ../../openapi.public.json --json > gaps.json
```

The Zod count (280) already includes the 30c upload and listen bodies (it
was 284). The spec counts come from an export taken before them, so the next
export drops 4 operations from `no-request-body`.
