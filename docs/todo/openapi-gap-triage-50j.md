# OpenAPI gap triage (next-50j)

**Status:** open (triage note; not a full close of ~280 gaps)

Source: `pnpm --filter @tahti/api openapi:gap-audit` (`apps/api/src/lib/openapi-route-gaps.ts`).

## Intentional / low priority (leave)

- Most `/api/admin/*` internal board tools — document when touched; not a public contract.
- Internal `/internal/*` and stream-sidecar auth — not public OpenAPI.
- Health / metrics probes.

## Fix when next touching the route

- `/api/me/sound/:id/shares/:shareId/events` (next-50j) — add response schema when the UI consumes it.
- Remaining `/api/me/posts` family already uses `openApiBody` (next-30b).
- Public embed/smartlink GETs — prefer response schemas when DTO churn settles.

## Done this batch

- Register / share audit routes stay consistent with existing OpenAPI patterns where schemas already exist.
- Gap audit script remains the single inventory; do not invent a second list.
