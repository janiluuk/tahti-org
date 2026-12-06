# docs/todo — work index

Agents: read this file instead of skimming `docs/todo/`, `docs/`, or
`docs/technical/` for "what's next". This repo already has hygiene rules for
`docs/todo/` in `CLAUDE.md` and `.cursor/rules/todo-history.mdc` — this file
is the missing navigation layer on top of them: one place that points at
every open todo, every roadmap/planning doc, and every archived-and-why.

Status values: `open` | `blocked` | `partial`.

## Active todos (`docs/todo/*.md`)

One file per in-progress task. When a task ships, fold it into
[`HISTORY.md`](HISTORY.md) and delete the file — see `CLAUDE.md`.

| Status  | File                                                                                   | One-line                                                                                                                                                                           |
| ------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| partial | [notification-track-cover-thumbs.md](notification-track-cover-thumbs.md)               | Notification.imageUrl + create/read enrichment; PR #1223; left: merge + deploy                                                                                                      |
| open    | [home-hetzner-failover.md](home-hetzner-failover.md)                                   | Home-primary + Hetzner HEL1 warm DR + Cloudflare DNS; docs/costs done; left: provision HEL1 after MinIO Phase 0–4                                                                  |
| partial | [go-live-api.md](go-live-api.md)                                                       | Go live redesign API: player + recorder reconnect + alwaysMirror restore shipped; left: PRIVATE HLS is hide-by-URL only                                                            |
| partial | [api-player-gap-mapping.md](api-player-gap-mapping.md)                                 | Cross-repo API ↔ player: batches 1–14 (catalog honesty, comments/mentions/social OpenAPI); leftover real Bandcamp import + prod HLS cutover                                        |
| partial | [api-redis-stall-resilience.md](api-redis-stall-resilience.md)                         | Redis command timeout + short bypass after a timeout so a stalled Redis can't hold API requests; latency and disk alerts. Left: deploy, and move Redis off vimage's HDD            |
| open    | [tahti-local-onboarding.md](tahti-local-onboarding.md)                                 | New box tahti.local (192.168.2.107): move MinIO there (LAN remote-service pattern) + add it to the vimage6 monitoring dashboards                                                   |
| open    | [internet-radio-now-playing-yle-nelonen.md](internet-radio-now-playing-yle-nelonen.md) | 2 of 6 stations shipped; Yle needs an app-key, Nelonen Media needs its now-playing API found via browser network inspection                                                        |
| partial | [pattern-detection.md](pattern-detection.md)                                           | Engagement pattern detectors + grant preview + daily audit + appeal API; left: threshold tuning, board anomalies UI                                                                |
| partial | [backdrop-video-renditions.md](backdrop-video-renditions.md)                           | Channel backdrop videos transcoded to 720p/1080p MP4 + poster on upload, daily backfill for older uploads; left: ship + renditions cleanup                                         |
| partial | [oauth-google-facebook-login.md](oauth-google-facebook-login.md)                       | Google / Facebook sign-in API and leftovers shipped; left: ops creates OAuth apps and sets secrets per host                                                                        |
| partial | [e2e-journey-audit.md](e2e-journey-audit.md)                                           | `tests/e2e/` split into anonymous / listener / artist / admin journeys + audit findings; journeys still drive the removed Next `apps/web` and need porting to the tahti-player SPA |
| open    | [e2e-screenshot-atlas.md](e2e-screenshot-atlas.md)                                     | Screenshot atlas with richer seed data; capture scripts target the removed `apps/web`, so captures need the tahti-player SPA                                                       |
| partial | [worker-lane-mismatch-minio-cleanup.md](worker-lane-mismatch-minio-cleanup.md)         | Worker lane-mismatch fix + MinIO storage cleanup, applied live on prod; redeploy pending                                                                                           |
| partial | [next-40-org-slices.md](next-40-org-slices.md)                                         | Next 40 org slices; OpenAPI/TestContext/private-HLS spike moved to next-30b; left: retention worker, e2e screenshots, prod MinIO asserts                                           |
| partial | [next-30b-org-slices.md](next-30b-org-slices.md)                                       | Next 30b org: OpenAPI gap audit + posts bodies, TestContext, private HLS spike, chart exclusions; left: player map follow-ups                                                      |
| partial | [cdn-cache-control.md](cdn-cache-control.md)                                           | cdn.tahti.live immutable Cache-Control for hashed images: Caddyfile + assert script shipped; left: apply on vimage openresty and run the assert                                    |
| Status  | File                                                                                   | One-line                                                                                                                                                                           |
| ------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| partial | [go-live-api.md](go-live-api.md)                                                       | Go live redesign API: player + recorder reconnect + alwaysMirror restore shipped; left: PRIVATE HLS is hide-by-URL only                                                            |
| partial | [api-player-gap-mapping.md](api-player-gap-mapping.md)                                 | Cross-repo API ↔ player: batches 1–14 (catalog honesty, comments/mentions/social OpenAPI); leftover real Bandcamp import + prod HLS cutover                                        |
| partial | [api-redis-stall-resilience.md](api-redis-stall-resilience.md)                         | Redis command timeout + short bypass after a timeout so a stalled Redis can't hold API requests; latency and disk alerts. Left: deploy, and move Redis off vimage's HDD            |
| partial | [public-collection-cover-urls.md](public-collection-cover-urls.md)                     | Public collection covers (flag + resolve paths); left: prod flag + migrate `--apply` for legacy keys                                                                               |
| partial | [next-50j-org-slices.md](next-50j-org-slices.md)                                       | Next 50j org: register no channel, public-cover migrate dry, ETag, share audit, isPublic covers                                                                                    |
| open    | [tahti-local-onboarding.md](tahti-local-onboarding.md)                                 | New box tahti.local (192.168.2.107): move MinIO there (LAN remote-service pattern) + add it to the vimage6 monitoring dashboards                                                   |
| open    | [internet-radio-now-playing-yle-nelonen.md](internet-radio-now-playing-yle-nelonen.md) | 2 of 6 stations shipped; Yle needs an app-key, Nelonen Media needs its now-playing API found via browser network inspection                                                        |
| partial | [internet-radio-now-playing-yle-nelonen.md](internet-radio-now-playing-yle-nelonen.md) | Radio Rock, Suomipop, YleX parsers shipped; YleX needs `YLE_AREENA_APP_ID`/`YLE_AREENA_APP_KEY` set in prod                                                                        |
| partial | [pattern-detection.md](pattern-detection.md)                                           | Engagement pattern detectors + grant preview + daily audit + appeal API; left: threshold tuning, board anomalies UI                                                                |
| partial | [backdrop-video-renditions.md](backdrop-video-renditions.md)                           | Channel backdrop videos transcoded to 720p/1080p MP4 + poster on upload, daily backfill for older uploads; left: ship + renditions cleanup                                         |
| partial | [oauth-google-facebook-login.md](oauth-google-facebook-login.md)                       | Google / Facebook sign-in API and leftovers shipped; left: ops creates OAuth apps and sets secrets per host                                                                        |
| partial | [e2e-journey-audit.md](e2e-journey-audit.md)                                           | `tests/e2e/` split into anonymous / listener / artist / admin journeys + audit findings; journeys still drive the removed Next `apps/web` and need porting to the tahti-player SPA |
| open    | [e2e-screenshot-atlas.md](e2e-screenshot-atlas.md)                                     | Screenshot atlas with richer seed data; capture scripts target the removed `apps/web`, so captures need the tahti-player SPA                                                       |
| partial | [worker-lane-mismatch-minio-cleanup.md](worker-lane-mismatch-minio-cleanup.md)         | Worker lane-mismatch fix + MinIO storage cleanup, applied live on prod; redeploy pending                                                                                           |
| partial | [next-40-org-slices.md](next-40-org-slices.md)                                         | Next 40 org slices; OpenAPI/TestContext/private-HLS spike moved to next-30b; left: retention worker, e2e screenshots, prod MinIO asserts                                           |
| partial | [next-30b-org-slices.md](next-30b-org-slices.md)                                       | Next 30b org: OpenAPI gap audit + posts bodies, TestContext, private HLS spike, chart exclusions; left: player map follow-ups                                                      |

## Roadmap & planning (broader than a single task)

These aren't per-task todos — they're the standing status/decision docs this
repo already uses. `docs/AGENT.md` names them as canonical; this table adds
the "is it actually fresh" read before you trust one blindly.

| Doc                                                        | What it's for                                                                                                                          | Freshness                                                                                                                                     |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| [`../project-roadmap.md`](../project-roadmap.md)           | Master milestone matrix (M0–M21) + handover checklist — the single source of truth for build status                                    | Header says "updated 2026-06-05"; cross-check against `remaining-work.md` (2026-09-05) and this INDEX before quoting an exact milestone state |
| [`../remaining-work.md`](../remaining-work.md)             | Consolidated `[ ]`/`[~]` checklist compiled from `project-roadmap.md` + `future-improvements.md` + archived session leftovers          | Last compiled 2026-09-05                                                                                                                      |
| [`../planning-decisions.md`](../planning-decisions.md)     | Every unresolved architectural/legal/product decision blocking a milestone — work through in order, early decisions unblock later ones | Not date-stamped; skim the `OPEN` rows                                                                                                        |
| [`../DECISIONS.md`](../DECISIONS.md)                       | Every settled decision (org, money, platform, features) in one table per area; append-only                                             | Consolidated 2026-11-03                                                                                                                       |
| [`../future-improvements.md`](../future-improvements.md)   | Deferred-from-roadmap work + engineering efficiency backlog                                                                            | "Last reviewed: 2026-06-05" — 3 months stale as of this pass, re-verify before acting on any single line                                      |
| [`../cloud-import-roadmap.md`](../cloud-import-roadmap.md) | Scoped: cloud-drive import beyond the shipped Google Drive phase 1                                                                     | Small, self-contained, not part of the milestone matrix                                                                                       |
| [`../governance-worklog.md`](../governance-worklog.md)     | Open-items-only governance checklist (member journey / board ops / technical integrity) — already follows the "open only" hygiene rule | Current                                                                                                                                       |
| [`../worklogs/`](../worklogs/)                             | Session worklogs — kept only while a session still has open follow-ups                                                                 | One open: STREAM-011 HLS spike (true-lossless fMP4)                                                                                           |

## Cross-repo pointers

- [`../../ops/nuclear-web-cutover.md`](../../ops/nuclear-web-cutover.md) (Tahti Player web cutover) points at `../tahti-player` — no real plan content lives on this side.

## Archived (historical, superseded — do not treat as current status)

[`../archive/`](../archive/) — `delivery-phases.md` + `phase-1.md`…`phase-12.md`,
moved here 2026-09-08. Each already self-labeled "historical planning spec,
written prospectively, superseded by `project-roadmap.md`'s milestone
matrix" — they were still sitting in `docs/` and `docs/technical/` (active
doc territory) despite saying so. Kept for original implementation recipes,
plus `delivery-phases.md`'s still-useful Scaling reference / Rollback
procedure sections. See [`../archive/README.md`](../archive/README.md).

## Fold rule (copy into CLAUDE / chat)

```
Done task → append a compact dated section to docs/todo/HISTORY.md → delete docs/todo/<file>.md
         → move real leftovers into docs/remaining-work.md or a new slim todo
Never leave a shipped file sitting in docs/todo/. This repo's own CLAUDE.md
and .cursor/rules/todo-history.mdc already say so — this INDEX just makes it
visible fast when that rule gets skipped (it did, 4 times, before this pass).
```
