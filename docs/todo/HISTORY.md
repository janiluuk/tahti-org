## 2026-12-07 — Notification track cover thumbs (fold)

From `notification-track-cover-thumbs.md`. Prisma `Notification.imageUrl`,
create-path populate, GET enrichment (`attachNotificationImages`), OpenAPI —
merged as PR #1223 (`2616342`). Production deploy
[47716928402](https://github.com/janiluuk/tahti-org/actions/runs/47716928402)
(workflow_dispatch, `fef3e93`, success). Live
`https://api.tahti.live/api/version` → `fef3e93`; live OpenAPI
`GET /api/me/notifications` items require nullable `imageUrl`. Compose
`db-push` (`migrate deploy`) gated API start. Authenticated inbox curl
left for a signed-in session (no prod credentials here).

## 2026-12-05 — Last 33 OpenAPI request bodies (audit clear)

`openApiBody` + `handlerValidatedBody` on the remaining Zod bodies outside
Studio: admin add-ons, internal Icecast/RTMP/Discord/radio, newsletter,
releases (artwork, tracks, stems, versions, smartlink), reactions, reports,
support replies, and venues. Static gap audit: 33 → 0 undocumented Zod bodies.

## 2026-12-05 — Remaining 50 Studio OpenAPI request bodies

`openApiBody` + `handlerValidatedBody` on the last 50 `/api/me` writes
(moderators through TOTP), including the publish-defaults route whose
hand-written JSON body is now the Zod schema. Static gap audit: 83 → 33,
all of them `admin/` or `internal/`. Studio request bodies are covered.

## 2026-12-05 — 50 Studio OpenAPI request bodies

`openApiBody` + `handlerValidatedBody` on 50 `/api/me` writes
(announcements through messages) so the published spec shows the Zod body
the handler already enforces, without Fastify AJV changing the 400s.
Static gap audit: 133 → 83 undocumented Zod bodies. Left: admin, internal,
and the remaining `/api/me` writes (password onward).

## 2026-12-03 — Next 50 (org): appeals, retention, cookies, ops scripts

With tahti-player `next-50-batch-2026-12.md` / `feat/next-50-slices`:

- Pattern-fraud appeal API (`PatternFraudAppeal`, `/api/me|admin/pattern-fraud-appeals`).
- `notification-read-retention` + `chat-removed-retention` on `light-daily`; association `signatories`; release batch mutation rate tune.
- CSRF/session cookie docs (`docs/technical/csrf-and-session-cookies.md`); MinIO image-originals CORS; Discord radio audio env example.
- Ops: `dedupe-beta-sound-mp3s.ts` (applied on prod), Selects Fill→Replace dry-run, `assert-app-url-apex.sh`, restore-test cleanup + backup.sh guard; `tools/experiments/` note for deforum.
- Folded `admin-cli-consolidation.md` (tahti-ops only). Rate-limit fail-closed + fallback pool cap already in place.

## 2026-12-03 — Operator CLI is tahti-ops (fold admin-cli)

Settled: do not build `tahti-admin` in this repo. Operator scripts stay under
`scripts/` as shims/hints; the CLI surface is sibling `tahti-ops`. Folded
`admin-cli-consolidation.md`. See DECISIONS 2026-12-03.

# Todo history

Completed work lands here — **append, never overwrite**. Active work stays in `docs/todo/*.md`
(except this file). See `CLAUDE.md` and `.cursor/rules/todo-history.mdc`.

Each entry is a compact dated section (original filename + what shipped). Do not paste full
session transcripts. Leftover open items go to `docs/remaining-work.md` or a new todo file.

## 2026-12-02 - Channel clip editor folded

From `channel-clip-editor.md`. The editor shipped 2026-10-27 (tahti-player HISTORY "24/7 channel clip editor"); the todo was never folded. Since then: clip list statuses Processing / Render failed / Paused, and in-browser recording via AudioWorklet to 32-bit float WAV (10 min / 50 MB cap).

## 2026-11-30 — Helsinki events importer: daily refresh

From `events-import-daily.md` (tracked in tahti-player). `import-helsinki-music-events` now runs daily at 03:35 (was every 6 h) and refreshes what it imported earlier: a rescheduled event moves (only start, end, place and location are overwritten, so board edits to title and text stay), an event the city cancelled or deleted is dropped when it is still a draft and marked `CANCELLED` when published, found from the listing or by a single lookup (404 or `deleted`; at most 50 per run, none beyond a capped fetch). An empty response or a failed lookup never changes existing rows; fetches retry 3 times with growing delay, then fail the run. Paging follows `meta.next` up to 10 pages; the per-run cap is `HELSINKI_EVENTS_PER_RUN` (default 100). Import stays DRAFT for board review. Not done: wider sources than the Helsinki music keyword, ranking and dedupe of multi-night runs, repeated-failure alert, production run.

## 2026-11-23 — Artwork preset covers: production backfill

From `artwork-preset-covers.md`. Ran `apps/api/scripts/backfill-preset-covers.ts`
on production (dry run, then apply): 2 sounds, 1 collection and 4 channel
avatars got a preset cover. Worker-created sounds already get a preset at
create (#1041). Accounts with a generated SVG avatar keep it; only empty
avatars get a preset.

## 2026-11-22 — Artist Link page API

From `artist-link-page.md`. `User.linkPageJson` + `LinkPageConfigSchema`;
`PATCH /api/me/profile` `linkPage`; public profile `linkPage` (merged links,
curated/default sounds & sets, `playMode`). `resolveArtistUrl` →
`username.tahti.live` full site; `resolveLinkPageUrl` → apex `/u/:username`.
Migration `20261122180000_user_link_page`. Ships with tahti-player Link page UI.

## 2026-11-21 — Google and Facebook sign-in: API leftovers

From `oauth-google-facebook-login.md` (branch `feat/oauth-signin-production`).
`GET /api/auth/me` returns `hasPassword`. `POST /api/me/password/set
{ password }` → 204 (409 when a password exists; signup rules, argon2id,
security notice, auth rate-limit bucket; sessions stay, pending reset links
dropped). Forgot-password also mails password-less accounts with a verified
email (same generic response). OAuth signup without a provider email →
`oauth_error=email_required`. Data export `linkedAccounts` (provider, email,
linkedAt). Provider tokens are never stored, so unlink has nothing to revoke.
Production compose passes `GOOGLE_OAUTH_*`, `FACEBOOK_OAUTH_*`,
`GOOGLE_DRIVE_*` to the api. Ops item left in the todo.

## 2026-11-21 — Google and Facebook sign-in (API)

`OAuthAccount` + migration `20261121120000_oauth_accounts`; `GET
/api/auth/oauth/providers`, `/:provider/start` (code + PKCE + state in a
signed cookie), `/:provider/callback` (sign in, link, or create; verified
Google email auto-links only to a verified account; Facebook never
auto-links; 2FA returns `oauth=totp&challengeId`), `GET/DELETE
/api/me/oauth-accounts` (409 on last login). Shared `lib/login-session.ts`
for password, TOTP and OAuth sign-in. Leftovers stay in
`oauth-google-facebook-login.md` (ops secrets, set-password flow).

## 2026-11-20 — Finnish in-app notification templates

Expanded `notification-copy` EN/FI for remaining `packages/db` writers
(`notifications.ts` + listening-party notices); fan-outs resolve per
recipient `User.uiLocale`. Caller-supplied titles stay as-is
(`notifyJobOutcome`, board account change, admin test). Folded
`finnish-api-notifications.md`.

## 2026-11-20 — Event image gallery with captions

`ArtistEvent.gallery` (Json, default `[]`, migration
`20261120120000_artist_event_gallery`): up to 30 `{ url, caption }` items,
validated by `ArtistEventGallerySchema` (http(s) url, caption max 300). POST /
PATCH `/api/me/events` accept it (PATCH replaces the list); every event
serializer returns it. Folded `event-gallery.md`; the web client is tracked in
tahti-player `docs/todo/discover-events-tab.md`. PR #1122.

## 2026-11-19 — User.uiLocale + first FI notification template

`User.uiLocale` (`en`|`fi`|null) + profile GET/PATCH; `THEME_UNDER_REVIEW`
uses `notification-copy` EN/FI. Player Language panel persists and hydrates.
Leftover: migrate remaining notification templates → keep
`finnish-api-notifications.md` partial.

## 2026-11-19 — LAN ops: workers redeploy, Yaniho peaks, artist-site fold

`./scripts/redeploy-media-workers.sh` on vimage (0d5ad0cd) + vimage7
transcode. Prod had **0** stuck PENDING/PROCESSING (rawKey, >1h). Yaniho
READY sounds: 100; missing peaks/editorPeaks with audio: **0** (no enqueue).
Migration `20261105180000_channel_site_chrome` applied; Channel
`showSiteSidebar` / `showSiteBottomBar` / `showSiteHeader` present. Folded
`worker-stuck-pending-ops.md`, `peaks-gap-audit.md`, `artist-site-chrome.md`.

## 2026-11-19 — Listener stats URL + owner moderator + Radio watchdog folded

Folded `listener-stats-origin-url.md` (referrerUrl + OpenAPI regen note in
api-client README; player Sites/Pages UI in sibling) and
`channel-owner-auto-moderator.md` (API #1109 + player hide-remove). Folded
`tahti-radio-always-on-watchdog.md` (always-on ignore hard cap, switchover
force restart, Selects fallback, `scripts/recover-tahti-radio.sh` — shipped
#1110). Peaks gauge on `GET /metrics`. Finnish notification bodies blocked on
missing `User.uiLocale` → `finnish-api-notifications.md`.

## 2026-11-18 — Library management port folded

Cloud Sounds library management Next 30 all shipped (org + player). Folded
`library-management-port.md`. Audience URL follow-on:
`listener-stats-origin-url.md`.

## 2026-11-13 — worker lane hand-off leftovers (code)

Folded `worker-lane-handoff.md` code leftovers: `enqueueHearthisExport` now
calls `clearFinishedJob` before re-adding the fixed job id (same pattern as
embed-localize / streaming-copy / editor peaks). Ops scripts
`redeploy-media-workers.sh` and `recover-stuck-sound-transcodes.sh` added.
Player empty-lane Admin Workers warning ships in tahti-player. Leftover ops
(deploy + drain PENDING) → `worker-stuck-pending-ops.md`.

## 2026-11-11 — release track stems

Owners and board admins can attach vocals, drums, bass and other stems to a release track (`ReleaseTrackStem`, cascade on track/release delete). Prepare/complete upload serves the source file as playable audio. Stems are included on the owner release, the published smart link, the public profile and the linked track, and hidden when playback of the parent track is gated. Folded `release-track-stems`.

## 2026-09-23 — booking→show series link (tahti-player god-module-restructure follow-up)

Shipped in [#553](https://github.com/janiluuk/tahti-org/pull/553), the last
remaining item from the god-module-restructure API-gaps pass: `RadioSlotBooking`
has no direct FK to `LiveShowSeries`, only an indirect link through the
optional `LiveShowEpisode.radioSlotBookingId`. `GET /api/me/radio-slot-bookings`
now joins through that relation (`take: 1, orderBy: createdAt desc` as a
defensive tiebreak, since the relation itself has no unique constraint even
though the recording flow only ever creates one episode per booking) and
returns `showId`/`showTitle`/`showDescription`/`coverUrl`/`episodeNumber`
when an episode has claimed the booking. Chose this over adding a new FK
column + migration — reversible, no schema change, and a real FK can still
be added later if this indirect join ever becomes a real pain point. All
four items from the original API-gaps list are now closed: this one,
release-by-id and sound/collection counts (#551), and stats custom-range
windows (#552).

## 2026-09-23 — stats custom-range windows (tahti-player god-module-restructure follow-up)

Shipped in [#552](https://github.com/janiluuk/tahti-org/pull/552), the
remaining item from the god-module-restructure API-gaps pass above:
`GET /api/me/stats/top-tracks` and `/top-countries` gained an optional
`{from, to}` window on `buildTopTracksStats`/`buildTopCountriesStats`,
mirroring the pattern `buildArtistPlaysStats` already used for
`GET /api/me/stats/plays`. Previously both routes only accepted the
`'1'|'7'|'30'|'all'` range enum, so tahti-web's Stats page silently fell
back to a 30-day window whenever "Custom" was picked. `top-lists`
(period-bucketed: week/month/half_year/all_time, cached) is a separate,
coarser system with no day-level or arbitrary-range concept — left out,
would need the cache-key scheme extended to a since/until pair. Backend-only;
the tahti-web side (wiring `range=custom&from=&to=` through) is a follow-up.

## 2026-09-23 — god-module-restructure API gaps (tahti-player)

Shipped in [#551](https://github.com/janiluuk/tahti-org/pull/551): three
small routes requested by tahti-player's `docs/todo/god-module-restructure.md`
"Backend / API needed" list, picked up after the user authorized backend work
in this repo. `GET /api/me/releases/:id` (release detail was fetching every
release just to find one client-side — reuses a `meReleaseSelect`/
`serializeMeRelease` extracted from the existing list route so both return
the identical shape). `GET /api/me/sound/count` and
`GET /api/me/collections/count` (cheap `prisma.count()` routes for dashboard
tiles that only needed a total; added a shared `CountSchema` to
`@tahti/shared`). The releases dashboard tile needed no new route —
`GET /api/me/releases` already returns `total`, it was just unused by the
frontend. Two items from that same list were investigated but not
implemented here: `showId` on booking rows (no direct FK from
`RadioSlotBooking` to `LiveShowSeries`, needs a design decision on join-
through-episode vs. a new FK column) and custom date-range windows for the
three top-list stats routes (enum-only ranges today; the plain plays/summary
endpoint already has the pattern needed, extending it touches 3 routes + 2
lib files). Both left as follow-up work, not tracked in a slim todo since
neither is in-flight. Companion frontend PR:
[tahti-player#132](https://github.com/janiluuk/tahti-player/pull/132).

## 2026-09-16 — internet-radio-now-playing-scraper.md

Shipped (partial) in [#531](https://github.com/janiluuk/tahti-org/pull/531):
a 10-minute cron
(`apps/worker/src/jobs/internet-radio-now-playing-sync.ts`) that refreshes
`InternetRadioStation.currentProgramTitle`/`currentProgramArtist` for
stations a user has actually added — never the raw preset catalog — and
only for hosts with a working parser, so unsupported stations are skipped
without a wasted fetch on every tick. Two of the six Finnish presets are
implemented and verified against the live sites: **radiohelsinki.fi**
(server-renders the current show + song directly, no client fetch
needed) and **radioplay.fi** — Bauer Media, covers both **NRJ** and
**Radio Nova** (embeds a hydration state blob; takes the last non-empty
`stationNowPlaying` object, since earlier ones can be empty sibling-
station placeholders). Not implemented: **YleX** (Yle Areena is a fully
client-rendered SPA with nothing in the initial HTML; Yle's real
program-guide API needs a registered app key not available in this
session) and **Radio Rock**/**Suomipop** (Nelonen Media — no now-playing
data found in the static HTML or any obvious embedded state). Frontend:
`internet-radio-panel.tsx` shows the cached title/artist under each
station and links the station name to its `programmingUrl` (external)
for click-through. Remaining work (Yle app-key registration, a Nelonen
Media parser) moved to a fresh slim todo,
`internet-radio-now-playing-yle-nelonen.md`.

## 2026-09-16 — embed-track-manual-import.md

Shipped in [#528](https://github.com/janiluuk/tahti-org/pull/528): a manual
"Import" action in the track editor's Audio tab for `HEARTHIS_EMBED` tracks
(`POST /api/me/sound/:id/import-embed`), re-checking downloadability via the
hearthis.at API and re-enqueueing the existing localize-to-real-audio job on
demand. Also fixed a real bug found while investigating: the existing
automatic localize job never cleared `embedUri`/`embedProvider` or reset
`contentType` off `EMBED` once real audio landed, so even tracks localized
through the already-shipped automatic path kept rendering as embeds
everywhere. New `Sound.embedSourceUrl` column persists the original
hearthis.at track URL for the re-fetch (`embedUri` only holds the bare
numeric id used for the embed iframe). No leftovers — `SPOTIFY_EMBED`/
`MIXCLOUD_EMBED` genuinely have no download path to extend this to.

## 2026-09-16 — bloom-visualizer-preset.md

Shipped in [#530](https://github.com/janiluuk/tahti-org/pull/530): the
Backdrop preset system (`Channel.backgroundVisualPreset` /
`useBackgroundGradient` / `backgroundColorSchemeJson`) had been fully wired
through the API for a while but had zero frontend consumer — no picker, no
renderer, no per-preset settings storage. Built all three, shipping a
selective-bloom preset (Three.js `UnrealBloomPass`) as the first
implemented option: `BloomPreset` (glowing orbs, colored from the
channel's palette, speed/intensity/audio-reactive knobs reusing the
existing `{speed, intensity, scale, audioReactive}` settings shape via a
new `backgroundVisualSettingsJson` column), `ChannelBackdropVisualizer`
mounted on the public channel page (active only while nothing is
playing — the header preset already covers "what's on"), and
`BackdropPresetPanel` — a compact "Backdrop" section in the existing
Visual style dashboard panel, plus the live channel-editor preview. The
other three `BACKGROUND_VISUAL_PRESETS` ids (`INTERACTIVE_POINTS`,
`FAT_LINES`, `VIDEO_KINECT`, `BACKDROP_AREA`) remain reserved/
unimplemented — the picker only offers Bloom. Not manually verified in a
live browser (Chrome extension was disconnected this session) — verified
instead via a full curl-based round trip (login → PATCH → public GET)
confirming the settings persist and reach the public channel payload, plus
`pnpm ci:check` and new API test coverage (`channel-visual.test.ts`).

## 2026-09-16 — loading-indicators-playables.md

Shipped in [#529](https://github.com/janiluuk/tahti-org/pull/529): a single
shared `Spinner` component (`packages/ui`, `.ui-spinner--sm`/
`--md`) replacing three near-duplicate ad-hoc spinner CSS blocks
(`WaveformPlayer`'s `.waveform-player__spinner`, the mini-player's
`.mini-player__spinner`, and reusing the existing `waveform-player-spin`
keyframe under a generic name — `.studio-spinner`'s background-job spinner
left untouched, out of scope). Fixed a real gap in `use-player-load.ts`:
`buffering` was reset to `false` at the start of every `load()` call, so the
spinner only ever appeared after the browser's own `waiting` event fired —
often well after the click, with a dead-looking gap in between; now it's
`true` immediately (embeds excluded, they have no `<audio>` element to
derive it from). Wired the new spinner into: the mini-player collapsed bar
and full-player sheet's play buttons (already had ad-hoc spinners, now
sharing the same component), the queue panel's "Now playing" thumbnail
(previously had no loading state at all), `QueueThumb` for the rare
repeated-track-in-queue case, and the profile Tracks tab's cover-play
button. Added a `/dev/components` demo section. Not attempted: an
exhaustive audit of every other playable surface in the app (collection
rows, release rows, etc.) — flagged as follow-up if more turn up.

## 2026-09-15 — Motion PATCH: closeAt (voting-window adjustment)

Driven by `../tahti-player`'s `docs/todo/governance-gap-list.md` #15, not
a local todo file here. `PatchMotionSchema` (`packages/shared/src/dto/governance.ts`)
never accepted `closeAt` at all — added it, and `PATCH
/api/v1/governance/motions/:id` (`apps/api/src/routes/governance/index.ts`)
now applies it under the same DRAFT-only gate as title/description, with
`closeAt > openAt` validated the same way motion creation already does.
`openAt` stays fixed (not patchable — a draft hasn't opened, nothing to
reschedule the start of). 4 new cases in `motions.test.ts` (draft patch
OK, invalid `closeAt` 400s, blocked once OPEN with 409) — 11/11 green
against real Postgres. `eslint`/`tsc --noEmit` clean. Shipped in
[#525](https://github.com/janiluuk/tahti-org/pull/525).

## 2026-09-15 — mobile-player-nav-and-tahti-theme-visuals.md

Pointer-only file — the real work always lived in `../tahti-player`'s own
`docs/todo/` under the same filename. That side shipped it 2026-09-10
(workplan cycle 0.0.109): thumbnail glow via grid-level avatar wash + wider
`CardGrid` gap (per-card bleed abandoned), alongside a `tahti-theme-refactor`
Button call-site audit and the `tahti-dark` primary/secondary token pair
verification. This repo's pointer was never deleted after that shipped —
folding it now. No code changes on this side (this repo was always the
visual reference only, never the implementation target).

## 2026-09-15 — plugin-registry-extraction.md §6 test gaps

Closed the two remaining open rows in §6's test matrix, shipped in
`../tahti-player`'s [#85](https://github.com/janiluuk/tahti-player/pull/85):
`removeManagedPluginInstall` test coverage (plus a safety tightening found
while writing it — the guard only scoped to the whole appData dir, not the
plugins dir its own error message claims), and the `it.todo` for enable/
disable state surviving a simulated restart. The file itself stays open —
ownership-split sign-off and final extraction remain the real blocker, and
that's a product/architecture decision, not a code gap.

## 2026-09-15 — profile-branding-followups.md

Shipped in [#523](https://github.com/janiluuk/tahti-org/pull/523): five small
slices closing leftovers from three earlier merged PRs plus one direct
request. Wired `backdropUrl`/`nameplateText`/`nameplateColor` (exposed on the
public API by #522 but never rendered) into `ProfileHero`/`ProfileCover` and
the public `/u/[username]` page. Added an **Artist logo** section to Settings
→ Account → Branding — the underlying alpha-PNG `User.logoUrl`/`logoPlacement`
feature already existed end-to-end but its only upload UI lived in Settings →
Artist Info; added a second entry point reusing the same actions and the
existing AVATAR/COVER/BOTH placement enum. Added the crop step #522 left out
of the Channel Designer's own backdrop image upload. Backfilled two test
gaps: `pruneStaleWorkers()`'s 90-day cutoff (#520) and `GET
/api/admin/stats/cron-runs/history` (#515). All typecheck/eslint/prettier
clean; 22 tests passing (12 worker-registry, 10 admin-stats) against a real
Postgres. Not manually verified in a browser (no dev server in that session)
— worth a follow-up click-through of the Branding logo controls and the
Channel Designer backdrop crop.

## 2026-09-15 — channel-radio-show-now-playing-endpoints.md

Added `GET /api/v1/radio/show/:channelSlug/now-playing` and `GET
/api/v1/radio/show/:channelSlug/upcoming`, unblocking `tahti-player`'s
`listen-bugs-batch-2026-09-14.md` item #3 (RadioShowView.tsx now-playing/
upcoming). Reused the existing per-channel `nowPlayingTitle`/`...UpdatedAt`
columns (same 2-minute staleness window as `channels/get.ts`) and
`curatedRotationItem` queue-ordering logic already used by `/rotation` and
`nowPlayingNext`, rather than inventing a parallel data model. Both new
routes are scoped by `channelSlug` (any channel with a curated rotation),
not hardcoded to Tahti Radio. `upcoming` rotates the queue to start right
after the current track and drops the wrap-around duplicate of the current
track for short rotations (caught by a test, fixed before merge). 12/12
Vitest cases green against a real Postgres, plus `eslint`/`prettier`/
`tsc --noEmit` clean.

## 2026-09-15 — branding-nameplate.md

Shipped in [#522](https://github.com/janiluuk/tahti-org/pull/522): Settings →
Account → Branding panel (avatar/backdrop crop + nameplate pill). Generalized
the avatar-only crop modal into a reusable `ImageCropModal` (`aspectRatio` +
`shape` props) shared by the existing channel-identity avatar/logo crop and
the new backdrop crop. New `User.backdropUrl`/`nameplateText`/
`nameplateColor` columns, presign/upload/complete routes for the backdrop,
and `PATCH /api/me/profile` extended for the nameplate fields. 32 API tests
green. Follow-ups not in this PR, moved to `docs/remaining-work.md`: wiring
the new fields into the public `/u/[username]` hero, and a crop step for the
Channel Designer's own backdrop upload.

## 2026-09-15 — redis-memory-cleanup.md

Shipped in [#520](https://github.com/janiluuk/tahti-org/pull/520): prod
Redis `maxmemory 2gb` + `allkeys-lru` (previously unset — unbounded growth,
no eviction), bounded BullMQ `removeOnComplete`/`removeOnFail` retention
across `apps/api`/`apps/worker` queues, and `pruneStaleWorkers()` reaping
`workers:known` entries stale past 90 days. Left open: no unit test for the
90-day cutoff logic, moved to `docs/remaining-work.md`.

## 2026-09-12 — cron-runner-service.md

Shipped in [#515](https://github.com/janiluuk/tahti-org/pull/515): dedicated
`cron-runner` stack service owns BullMQ repeatable-cron registration so
worker replicas stop racing to delete/recreate the manifest — root cause of
a confirmed incident (duplicate `hls-minio-sync` registrations doubling
MinIO load, ~40s sync gaps). Adds bounded `CronRun.resultJson` plus a new
`GET /api/admin/stats/cron-runs/history` endpoint and `/admin/crons` admin
page. Fixed a zod `.int().positive()` schema that would have crashed
Fastify's ajv compiler at boot (same class of bug already worked around
elsewhere in the same file). Left open: no test for the new history route
(needs a live Postgres), moved to `docs/remaining-work.md`.

## 2026-09-12 — split-god-classes.md

Shipped in [#503](https://github.com/janiluuk/tahti-org/pull/503): split oversized
collections/sound/sound-editor routes, mini-player folder, player-context hooks,
pro-audio editor panels, collection editor chrome, admin files browser parts,
channel controls/identity, profile/about helpers, visual-preset thumbs, and
schedule add-show UI. Optional further peels (channel page ~759, pro-audio ~805,
tour-steps/seed scripts) left for later if needed.

## 2026-09-11 — admin-mail-stats-dashboard.md

Folded the contact-inbox metrics task after its Prometheus exporter, board-only
API endpoint, dashboard KPI tile, Grafana row, deployment wiring, and tests
landed.

## 2026-09-11 — squash-db-migrations.md

Folded the migration squash after the single baseline migration was verified
against throwaway Postgres and the deploy path was checked for compatibility.
No production migration action is required because the stack uses `prisma db push`.

## 2026-09-11 — plugin registry contract tests

Synchronized the Tahti checklist with the additive adapter and host contract
test suites already shipped in `../tahti-player`. Caller migration and the
ownership split remain intentionally open under the non-breaking guardrail.

The shipped contract-test row was removed from `docs/remaining-work.md` so the
open-work index contains only incomplete items.

Core player callers were then migrated to `pluginRegistryStore` in player PR
#46; the Tahti-side checklist now records that milestone as complete.

## 2026-09-08 — stale-todo sweep: 3 already-merged files never folded

Building `docs/todo/INDEX.md` surfaced three todo files whose branches
had already merged to `main` weeks ago but were never folded per this
file's own rule — folding them now instead of indexing stale entries:

- **stream-overlay-scrim-toggle.md** (PR merged via `d0478fb8`,
  2026-09-07): `Channel.streamOverlayScrimEnabled` + RTMP mirror scrim
  rectangle behind baked title/subtitle text. tahti-player frontend
  toggle confirmed wired (`StreamOverlayEditor.tsx`).
- **stream-overlay-show-title-toggle.md** (PR #441 merged, 2026-09-05):
  `Channel.streamOverlayShowTitle` — RTMP mirror renders no title/subtitle
  text at all unless the artist opts in (previously always rendered,
  falling back to display name). tahti-player frontend toggle confirmed
  wired.
- **recurrence-duration-overlap.md** (PR #476 merged): `ScheduledLiveShow.endAt`
  now set from `LiveShowSeries.recurrenceDurationMin` (falling back to
  `intervalHours`); overlapping generated/manual episodes rejected
  (409). Doc's own "Leftovers" note (public channel schedule cards
  still start-only) not re-verified — check before assuming still open.

## 2026-09-08 — pwyw-track-purchase-frontend.md

Doc said backend-only, frontend still to do in `../tahti-player`. Checked
`tahti-player/packages/tahti-web/src/views/TrackDetailView.tsx`: `buyTrack()`
already branches on `detail?.purchaseTierPriceOptional` and shows an amount
input; `api/types.ts` has the field on its track-detail type; `api/client.ts`'s
mock populates it from `tier?.priceOptional`. The doc's own "Not done here"
checklist is fully done — folding as shipped on both sides.

## 2026-09-04 — export-provider-contracts.md

Branch: `feat/export-provider-contracts` (checkout: `tahti-export-api`).

### 2026-12-04 — Next 30b: OpenAPI gaps, TestContext, chart exclusions

- `openapi-route-gaps` + `pnpm --filter @tahti/api openapi:gap-audit`; `openApiBody` on `/api/me/posts` writes and support contact.
- Shared `withArtistApi` Vitest helper; private HLS signed-GET spike doc.
- `PUBLIC_RANKING_EXCLUDED_USERNAMES` (yaniho) filtered from top-lists, loved, and admin buckets; aliases Selects exclusions.

### Goal

Expose versioned ExportProvider submit/status/webhook contracts so Nuclear can
move past metadata/deep-link export targets.

### Plan

1. Shared Zod DTO + list registry (Revelator real paths).
2. `GET /api/me/export-plugins` + thin submit/status aliases + webhook stub.
3. Credential lifecycle doc pointing at `/api/me/integrations`.
4. Tests + commit.

### Status

Shipped — see worklog `docs/worklogs/2026-09-04-export-plugin-contracts.md`.

## 2026-09-04 — listenbrainz-scrobble.md

Branch: `feat/listenbrainz-scrobble`.

### Goal

Submit-listens scrobbling via existing integrations credential store (not charts).

### Plan

1. Registry: `SCROBBLE` scope + `listenbrainz` provider; DTO + dashboard section.
2. `apps/api/src/lib/listenbrainz.ts` — validate-token + submit-listens.
3. Installer validates token before storing `{ userToken }`.
4. Fire-and-forget scrobble after successful listen-event create for session users.
5. Docs + unit/route tests; commit on branch.

### Status

Shipped — see worklog `docs/worklogs/2026-09-04-listenbrainz-scrobble.md`.

## 2026-09-05 — channel-designer-studio-rework.md

# Studio Channel Designer — uploads + section dropdown + help

## Goal

Rework `/dashboard/channel/edit` (core Studio) so it is usable:

1. Section **dropdown** (background, header/backdrop, player, tracks, collections, releases, …) instead of a tall vertical nav of instructional chrome.
2. **In-editor uploads** via `FileDropzone` — multi-image gallery DnD; video files auto-set header style to `VIDEO_LOOP`.
3. **Always-available page/background color pickers** (not buried behind visualizer ≠ MINIMAL / brand swatches only).
4. Move instructional copy into a collapsible **help** layer; forms stay compact.

## Status

Implemented on `feat/channel-designer-uploads-help` (2026-09-04).

## Verify

1. Open `/dashboard/channel/edit` — section dropdown at top of panel; no left vertical section list in the editor grid.
2. Background: change Background color — live preview wash updates (not stuck purple).
3. Header / backdrop: drop multiple JPGs into gallery dropzone; drop MP4 → header style becomes video loop.
4. Help (?) expands section instructions; forms have no long annotation paragraphs.

## 2026-09-05 — channel-look-extras.md

# Channel look-extras persistence

Merged: [tahti-org#435](https://github.com/janiluuk/tahti-org/pull/435) → `main`.

## Goal

Persist Channel Designer look extras that Nuclear previously kept only in
`localStorage` (`tahti.channelLookExtras.{slug}`) on the Channel model so
owner GET/PATCH and public channel/profile responses round-trip them.

## Status

Shipped on `main` (2026-09-04). Deploy prod next so migration
`20260904030000_channel_look_extras` runs. Nuclear client already sends
look extras on PATCH (`0.0.71`). Keep localStorage as cache until all envs
have the migration.

## 2026-09-05 — addons-rename-and-branding-widgets.md (shipped parts)

- DiscoWidget → Addon rename (tables, DTOs, routes, SDK, docs) + `enabledByDefault`.
- Bio clamp via `ExpandableText` on channel/profile pages.
- Open remainder: `docs/todo/channel-designer-blocks.md`.

## 2026-09-05 — listen-news-widget.md

Artist RSS/Atom `newsFeedUrl` → dashboard News feed panel + public `GET /api/v1/u/:username/news` on the channel page. PR [#432](https://github.com/janiluuk/tahti-org/pull/432).

## 2026-09-05 — track-detail-purchase-gate.md

`GET /api/tracks/:id` withholds `audioUrl` when gated; purchase-tier fields + download gate. PR [#434](https://github.com/janiluuk/tahti-org/pull/434).

## 2026-09-05 — lastfm-user-api-key-modal.md

Studio Last.fm Connect modal (user API key + secret → `POST …/lastfm/prepare` → OAuth). PR [#439](https://github.com/janiluuk/tahti-org/pull/439).

## 2026-09-05 — remaining-work done rows

Removed from `docs/remaining-work.md` (they were still listed as current work):

- STREAM-011 A (on-demand FLAC)
- Playwright smoke in CI (nightly)
- PLAT-082 Google Drive import audit-log
- Governance: advisory motions, public history API, meeting metadata/attendance/quorum

## 2026-09-05 — archived session worklogs

Compact shipped summaries. Leftovers live in `docs/remaining-work.md` § Session leftovers.

### 2026-08-17 — ci-pipeline-radio-storage-auth-fixes.md

CI prettier/SDK tug-of-war, Bearer token prefix, radio status from `RadioSlotBooking`, channel watchdog, member storage panel vs policy, forgot-password / resend-verification.

### 2026-08-25 — recurring-shows-account-restrictions-and-site-refresh.md

Live-show recurrence + missed-show queue + `AccountRestriction`; About/README screenshots; marketing slide deck; Grafana logs; channel compactness; hearthis mini-player; `app.tahti.live` NPM redirect fix.

### 2026-08-28 — refactor-sweep-beta-cta.md

Homepage/about beta CTA, `/join`→`/signup`, docs routing, `BetaApplyForm` when signup closed, prod seed guard, `resolveServerApiUrl`. Leftovers: R10–R14.

### 2026-08-29 — artist-admin-ux-audit.md

UX-01–04, UX-06–07, channel designer links/text overlay shipped. UX-05 partial (`FileDropzone` not yet on identity/album/multitrack).

### 2026-08-30 — admin-storage-usage-fix.md

Admin storage uses live `computeAllUsersStorageUsedBytes` + `softTargetBytes`; `revisionCount` on admin files.

### 2026-08-31 — discover-feed-cards.md

Discover “Your feed” cards, import-plugin contract start, Go Live polish, nav grouping, API cache coalescing. STREAM-011 B spike notes kept in remaining-work.

### 2026-09-01 — deploy-production-auto-deploy-fix.md

`deploy-production.yml` now runs `scripts/deploy_prod.sh`; removed dangerous lab-stack deploy path.

### 2026-09-01 — docs-staleness-audit.md

CDN doc superseded banner; worker-crons table corrected. Streaming-architecture vs live infra still unverified.

### 2026-09-01 — governance-route-map-update.md

Corrected actual admin governance routes (retracted a migration that never shipped). Orphan `/dashboard/channel/text` → redirect. Route 404 leftovers in remaining-work.

### 2026-09-01 — tahti-jam-and-mcp-endpoint.md

`/api/v1/mcp` search tool + Tahti Jam sessions/SSE. Multi-instance SSE still in-process.

### 2026-09-01 — responsive-usability-audit.md

Audit only; implementation list kept as `docs/todo/responsive-usability-audit.md`.

### 2026-09-03 — discord-bot-admin-settings.md

Encrypted `DiscordBotSettings` + admin PUT + internal credentials. Bot playback still local `tracks.txt`.

### 2026-09-03 — import-plugin-capability-contracts.md

`GET /api/me/import-plugins` live catalog. Export contracts later shipped separately (see 2026-09-04).

### 2026-09-04 — channel-look-extras.md / export-plugin-contracts.md / listenbrainz-scrobble.md

Look extras persistence; ExportProvider registry + Revelator aliases; ListenBrainz scrobble. Export webhook sync leftover in remaining-work.

### 2026-09-05 — lastfm-scrobble.md / stats-plays-hourly.md

Last.fm scrobble beside ListenBrainz. Artist plays `range=1` / custom / hourly buckets. PRs [#437](https://github.com/janiluuk/tahti-org/pull/437), [#438](https://github.com/janiluuk/tahti-org/pull/438).

### 2026-09-05 — governance-worklog delivered slice

Advisory motions, discussion, public history, meeting/document schema, attendance/quorum, governance journey tests, yearly transparency reports. Open items remain in `docs/governance-worklog.md`.

### 2026-09-06 — channel-designer-blocks.md / stream-manager-artist-page.md / governance-meeting-officers.md

Shipped on main: Channel Designer logo/addon blocks ([#445](https://github.com/janiluuk/tahti-org/pull/445)); stream manager on Studio overview ([#449](https://github.com/janiluuk/tahti-org/pull/449)); meeting officers ([#447](https://github.com/janiluuk/tahti-org/pull/447)).

### 2026-09-06 — restore-download-purchase-gate.md

Download gate restored (`ca7ee137`). Public list/play paths now use `resolvePlaybackGateStatus` before presigning: channel items, discover latest-tracks, Selects gallery, new-to-you, followed feed, collection pages, embed play, and smart-link tracks linked to a gated Sound. Channel-item cache no longer stores URLs. RSS omits `<enclosure>` for non-FREE sounds. Album `ReleaseTrack` files with no linked Sound have no purchase-tier field and stay streamable on the smart link.

### 2026-09-08 — sounds-player-artwork-overlay.md

Dashboard Sounds player: title/artist restored as a legible overlay on the waveform (was getting squeezed out of the icon row entirely), controls row stays one line, embed rows (Mixcloud/Spotify/Hearthis) no longer double up the provider label, row background now tints from the track's own artwork, and cover art renders as a consistent 1:1 square. Also fixed the Mixcloud/Spotify embed branch missing its `data-tahti-ui="brand"` wrapper (styles weren't applying at all) and added the missing Love/Download/Repost/Comments icons to embed-only rows. PR [#469](https://github.com/janiluuk/tahti-org/pull/469). Not verified against a live seeded app — see `docs/remaining-work.md`.

### 2026-09-06 — member-badge-profiles.md

Tahti ry `MemberBadge` on public profile + channel identity; join-date copy renamed to “Joined …”. PR [#456](https://github.com/janiluuk/tahti-org/pull/456).

### 2026-09-08 — channel-mobile-chat-and-live-player-ux.md

Channel page mobile/desktop chat and live-player polish, shipped on `feat/channel-mobile-chat-live-player-ux`: mobile chat hidden by default, fullscreen sheet on tap; desktop right-edge chat rail that collapses to a dock expand control; header/player shows REPLAY vs LIVE from Icecast `signalConnected`; live player title from `nowPlaying` metadata; corner "Profile »" link removed. PR [#472](https://github.com/janiluuk/tahti-org/pull/472).

### 2026-09-08 — responsive-usability-audit.md

All ten MOB-01–MOB-10 implementation items shipped: mobile-first `/listen` and `/radio` chrome plus shared `--fixed-stack-bottom` safe-area/mini-player/studio-nav contract ([#446](https://github.com/janiluuk/tahti-org/pull/446)); settings `MobileNavSheet` and admin logs Filter sheet ([#451](https://github.com/janiluuk/tahti-org/pull/451)); home single primary CTA + capped previews, idle auto-scroll removed, admin tables as stacked cards with `admin-table-wrap--tabular` opt-out for audit/ledger data (this repo's earlier session); Discover `ChipFilterBar` sheets and progressive-disclosure `StudioCollapse` forms ([#453](https://github.com/janiluuk/tahti-org/pull/453)). Audit notes stay in this file's 2026-09-01 entry above.

### 2026-09-08 — pwyw-track-purchase-frontend.md (stale — already done)

This repo's backend piece (`GET /api/tracks/:id` returning
`purchaseTier.priceOptional`, commit `032c804d`) shipped and merged to
`main` on 2026-09-07 as documented. Re-checked the sibling `tahti-player`
repo before picking up the "not done here" frontend leftover the doc
described, and it was already built: `TrackDetailView.tsx`'s buy button
checks `purchaseTierPriceOptional` and opens a PWYW amount dialog
(`pwywOpen`/`pwywAmt`) instead of always sending the suggested price,
`api/types.ts` and the mock `client.ts` carry the field, and
`PurchaseTiersEditor.tsx` already exposes the "pay what you want" toggle
artists use to create such a tier — folded there as part of
`tahti-player`'s own 2026-09-07 "Purchase-tier artist editor built"
HISTORY entry. No code changed in this repo; removing the stale todo file.

### 2026-09-08 — stream-overlay-scrim-toggle.md / stream-overlay-show-title-toggle.md (stale — already done)

Backend pieces (`Channel.streamOverlayScrimEnabled` and
`streamOverlayShowTitle`, `buildRtmpMirrorOutput` support) shipped
2026-09-05/07 as documented. Re-checked the sibling `tahti-player` repo
before picking up either doc's "not done here" frontend leftover, and
both toggles are already wired end-to-end: `StreamOverlayEditor.tsx`
renders both toggles, gates the title/subtitle inputs and the scrim on
`OverlayTextPreview`, and `api/broadcast.ts`'s `StreamOverlay` type/mock
fallback carry both fields — folded there as `tahti-player`'s own
2026-09-05 "cover upload UX fix + show title toggle + preview" and
2026-09-07 "Stream overlay scrim toggle: frontend piece" HISTORY entries.
No code changed in this repo; removing both stale todo files.

### 2026-09-08 — recurrence-duration-overlap.md

`ScheduledLiveShow.endAt` (nullable) now set from
`LiveShowSeries.recurrenceDurationMin` (fallback `intervalHours`);
generated recurrence occurrences that would overlap an existing channel
show are filtered out, manual schedule returns 409 on conflict, and the
studio schedule list surfaces the end time when known. PR
[#476](https://github.com/janiluuk/tahti-org/pull/476), merged. Public
channel schedule cards still show start-only — noted in
`docs/remaining-work.md`.

### 2026-09-08 — vimage6-monitoring-gauges-and-api-scrape-auth.md

Last open item was the bearer-token file for the `tahti_api_metrics`
Prometheus scrape — written to `prometheus.yml` but blocked on
`/opt/monitoring/prometheus/config/tahti-api-metrics.token` existing on
vimage6 (needs `INTERNAL_SECRET`, which this session can't read
unsupervised). SSH'd to `vimage6.local` (session had no route to the
plain `vimage6` hostname, but `.local` resolves) to check without
touching secrets: the token file exists (`tahti-api-metrics.token`,
written 2026-09-08 03:53, presumably via `deploy.sh`), `prometheus.yml`
has `bearer_token_file: /etc/prometheus/tahti-api-metrics.token` on the
`tahti_api_metrics` job, and Prometheus's own `/api/v1/query?query=up`
confirms `up{job="tahti_api_metrics"} == 1` — scrape is live and
healthy. Also confirmed every other job (`cadvisor`/`node`/
`docker-catalog` across all 10 hosts incl. vimage7) reports `up == 1`,
so the whole dashboard's data is now clean. No code or config touched
this session — read-only verification only.

### 2026-09-08 — governance-audit-log.md

All ten topics on `/admin/governance/audit` shipped across three slices:
notice publication (`MEETING_NOTICE_PUBLISH`) plus real per-recipient
delivery evidence (`GovernanceNoticeDelivery`, sent via
`sendGovernanceMeetingNoticeEmail`, bounce-marked by the existing
email-bounce webhook, `MEETING_NOTICE_SEND` audited, surfaced at
`GET /api/admin/governance/meetings/:id/notice-deliveries` and in
`governance-records-panel.tsx`'s expanded meeting row); minutes upload/
approve/sign/redact/publish as five distinct audited steps
(`minutesRedacted`, `minutesPublishedAt`); `BoardResolution` optionally
linked to a `GovernanceMeeting` (`meetingId`, cross-schema `admin`→
`governance`) with a `binding` flag, wired into `resolutions/page.tsx`'s
create form and table; and a new `conflicts` topic
(`GovernanceConflictDeclaration`, `CONFLICT_DECLARE`) replacing what had
been a "no data model yet" placeholder. Migrations
`20260908090000_governance_notice_delivery_minutes_publish_resolution_link`
and `20260908100000_governance_conflict_declarations`, both hand-verified
against a scratch `postgres:16-alpine` container (`prisma migrate dev`'s
shadow-db validation is blocked by a pre-existing, unrelated
migration-history bug — an early migration references the `channel`
schema before any migration creates it). Backend slice 2: PR
[#484](https://github.com/janiluuk/tahti-org/pull/484); frontend +
conflict-declarations slice 3 landed in the same commit as this fold.
Remaining known gap: notice open-tracking — no tracking-pixel infra
exists anywhere in this codebase, deliberately out of scope.

### 2026-09-08 — release-artwork-delete.md

`DELETE /api/me/releases/:id/artwork` plus the frontend wiring
(`CoverImageUpload`'s Remove button previously discarded its `null`
argument and just refreshed, so removing artwork never actually
persisted). PR [#480](https://github.com/janiluuk/tahti-org/pull/480),
merged. Todo file left un-folded after merge — folding now.

### 2026-09-08 — admin addons metadata edit + delete routes

`../tahti-player`'s admin Add-ons panel called `PATCH`/`DELETE
/api/admin/addons/:id` for metadata editing and deleting a widget, but
neither route existed server-side — only ever worked in that frontend's
mock mode (discovered while wiring the `enabled-by-default`/
`default-config` actions on the player side, a separate change). Added
both: `PatchAddonSchema` (`packages/shared/src/dto/addons.ts`, full
metadata replace — name/description/authorName/categories/iconUrl; slug
and scope stay immutable after registration) and the two Fastify routes
in `apps/api/src/routes/admin/addons.ts`, matching the file's existing
board-only/`ADMIN_ITEM_SELECT` conventions. `DELETE` relies on the
`Addon.versions`/`Addon.installs` cascade FKs already in `schema.prisma`
— no manual cleanup needed. New `addons.test.ts` (8 tests, register →
list → enabled-by-default/default-config → PATCH incl. 400/404 →
DELETE incl. 404) — this route file had **zero** test coverage before
this pass, despite being a fairly sophisticated board-only system
(moderation, MinIO-backed bundle upload/versioning).

**Found and fixed while testing:** the shared local dev Postgres
(`infra-postgres-1`, port 5432) was missing the two governance
migrations from this session's earlier PRs #484/#487
(`governance_notice_delivery_minutes_publish_resolution_link`,
`governance_conflict_declarations`) — `prisma migrate status` showed
them (and 146 other older migrations going back to June) as
"not yet applied" despite the live schema clearly having most of that
history's tables already, meaning `_prisma_migrations` bookkeeping on
this shared dev DB is badly out of sync with its actual schema (`migrate
deploy` refuses with P3005, "needs baselining"). Applied just this
session's own two migrations' SQL directly and marked them resolved,
narrowly — did **not** attempt to baseline or fix the other 146, that's
a separate, bigger job. This was silently failing `resolutions.test.ts`
(500s from missing `binding`/`meetingId` columns) for anyone running the
full suite locally against the shared dev DB; now passes. Flagging here
since it likely explains other "flaky" local-only failures other
sessions may have hit without realizing why.

Full `apps/api` admin/governance/webhooks/transparency suite (40 files,
187 tests) green after the migration fix.

### 2026-09-11 — cloud-import-abstraction.md

PLAT-081 added the shared `CloudImportProvider` contract and a Google Drive
implementation for paged listing, streamed downloads, and token revocation.
The existing Google Drive worker now downloads through that boundary without
changing import persistence or transcoding. Added provider contract tests and
documented the WebDAV/Open Cloud Mesh extension decision. Also reconciled
PLAT-084, whose Tauri CORS allowlist and tests had already shipped on 2026-09-08.
While running the full gate, fixed `/transparency` exporting a custom `studio`
page prop rejected by Next.js: both public and Studio routes now render a shared
non-route content component.

### 2026-09-11 — STREAM-011 HLS spike

Reviewed the pinned Liquidsoap 2.2.5 HLS behavior and official format guidance.
The follow-up implementation added a browser-compatible 320 kbps AAC rendition
and generated `master.m3u8` plus `master-free.m3u8` with AAC/MP3
`#EXT-X-STREAM-INF` entries. True lossless HLS remains open pending a
version-pinned Liquidsoap upgrade and hls.js/Safari playback checks.

### 2026-09-08 — governance meeting-minutes upload

Board admins had no way to actually upload a minutes file — the meeting
PATCH route accepted a `minutesKey` string, but nothing generated one,
and the field was never turned into a fetchable download URL either.
Added `POST /api/admin/governance/meetings/:id/minutes/prepare-upload`
(mirrors the addon bundle-upload pattern: presigned PUT, client PUTs
the file, then finalizes via the existing `PATCH .../:id`); `meetingResponse`
now computes a presigned `minutesUrl` (forces `Content-Disposition:
attachment`) instead of leaking the raw storage key. Frontend wiring
(`uploadAdminGovernanceMinutes()` in the AGM admin tab, plus a
member-facing meeting detail page) already shipped in the sibling
`tahti-player` repo. No separate todo file was tracked for this task.
PR [#489](https://github.com/janiluuk/tahti-org/pull/489).

### 2026-09-12 — Configure sound fallback cache root

Worker's `sound-fallback-cache.ts` jobs (`warm-sound-fallback-cache`,
`sound-fallback-cache-sync`) read `SOUND_CACHE_ROOT`, but only the legacy
`ARCHIVE_CACHE_ROOT` was ever set in the Compose and Swarm worker manifests —
the jobs silently no-op every run (empty `cacheRoot` short-circuits before
touching Prisma) despite the `/archive-cache` volume being mounted, and the
summary log only fires when `downloaded>0`/`pruned>0`, so the gap never
surfaced as an error. Confirmed live: every channel's Liquidsoap stayed
permanently on the buggy `archive_remote_url` fallback branch (`file.exists()`
is only checked once, at channel spawn) because `/archive-cache` never got
warmed — this is what silenced tahti-radio. Set `SOUND_CACHE_ROOT` alongside
`ARCHIVE_CACHE_ROOT` in both `infra/docker-compose.stack.yml` and
`infra/docker-stack.yml`, keeping the legacy variable for older images during
rolling deploys.

### 2026-09-21 — `/listen` "Your feed" redesign (`listen-your-feed-redesign.md`)

Replaced the banner-vs-updates-list split in `_your-feed-section.tsx` with one
unified `FeedCard` for every item kind (post/release/track), and added a
`Reveal` progressive-disclosure component to `@tahti/ui` (`brand/Reveal.tsx`,
with tests) so items expand in place instead of the ad-hoc "Read more" toggle
and the old `FeedPostModal` (now `_feed-post-edit-modal.tsx`, edit only). Feed
CSS in `components.css` / `admin-ui.css` trimmed accordingly. Presentation
only — `FeedItem` data shape and `/me/feed` API unchanged. PR #535.

### 2026-09-21 — Cron consolidation (`cron-consolidation.md`)

Cut registered BullMQ repeatables 28 → 17 without dropping behaviour. Added
`CronJobSpec.subTasks` and `runCronTasks` (per-task CronRun rows, isolated
failures, optional `parallel`), then merged jobs into dispatchers:
`fan-sub-daily`, `membership-daily`, `weekly-monday`, `media-daily-sweeps`,
`media-minute-tick`, `light-minute-tick`, `media-ten-minute-tick` and
`light-daily`. Admin cron dashboard expands dispatchers into per-task rows.
PRs #539, #541. Prod verification moved to `remaining-work.md`.

### 2026-09-22 — Discography track rows (`discography-track-row-unify.md`)

Public `/u` and `/c` layouts never imported `brand-studio.css`, so the Tracks
tab toolbar/filter pills rendered unstyled and didn't wrap on mobile. Added the
import to both layouts, unified track rows into a `TrackRow` component with a
single hover-reveal play overlay on the cover (removed the duplicate play
button), and added `use-cover-accent.ts` (client-side cover colour sampling)
for the per-row glow. Open a11y nit: cover-play and title buttons still share
an aria-label. PR #526.

### 2026-09-22 — Studio + admin professional polish (`studio-admin-professional-polish.md`)

Adopted the existing `StudioCollapse`/`Panel`/`Badge` components across studio
and admin instead of hand-rolled `<details>` blocks and inline `style={{}}`:
~20 `<details>` → `StudioCollapse` (incl. credits/version panels, preflight
"More options", Green room, add-show "More details"), `Badge` gained
`warning`/`error` variants, extracted a shared `VendorCard` on the vendors
page, admin dashboard and governance-records inline styles moved to scoped
classes, dead `.studio-details*` CSS removed. `admin-nav.tsx` reviewed and left
alone (inherent icon table). Leftover: `GreenRoomPanel` heading redundancy
(moved to `remaining-work.md`). PR #533.

### 2026-09-22 — Setup-channel wizard (`setup-channel-wizard.md`)

`/dashboard/setup-channel?step=1..5` is now a 5-step wizard instead of a
one-click blind provision: identity (name, logo, description), genres +
directory-listing opt-in (inverse of `topListsOptOut`, no new column), look
(links into the channel editor), rotation (no-tracks notice, else 24/7 toggle +
playlist editor link), go live (studio / view channel / finish).
`applyProgrammePatch` now rejects off→on `fallbackEnabled` with zero READY
sounds, protecting the dashboard toggle and admin route too. PR #543.
Leftovers (step 5 content, genre cap, local test gap) moved to `remaining-work.md`.

### 2026-09-22 — Plugin registry extraction (`plugin-registry-extraction.md`)

Ownership split (§7) and rollback plan (§5.5) accepted. Contract, `LazyStore`
registry and adapter moved into the `@tahti-player/plugin-registry` workspace
package in `../tahti-player`; player `pluginRegistry*.ts` are re-export shims,
Logger injected via `configurePluginRegistryLogger`, `PluginRegistryHost` stays
in player. Storage (`plugins.json`, `plugins.*`), bootstrap order and discovery
unchanged. Earlier steps: adapter + caller migration (player #46), host façade,
§6 tests 22/22 (player #85). PR tahti-player#121. Leftover (own-repo move)
moved to `remaining-work.md`; `App.hydration.test.tsx` fails on master
independently of this work.

### 2026-10-15 — Governance records API (`docs/governance-worklog.md`)

Sixty single-slice PRs (#763–#831), API only — no web pages. **Motions:**
seconding with seconders listed, proposer edit/withdraw of drafts, comment
removal, board circulation of a draft, meeting link, notifications (opened,
result, seconded, commented, circulated), a sha256 result certificate on close
with chained board corrections, and the certified tally in lists/history.
**Corrections:** members request register/record corrections (optionally naming
the record), the board answers, the member is told, and can withdraw an
unanswered one. **Documents:** versions name what they supersede, archive,
field edits. **Association:** registered details and contacts, auditors and
operations inspectors with terms, board roles and terms (end early with a
reason, board on a given day). **Yearly reports:** approve, publish, filing
date + reference, correct with kept revisions, archive. **Meetings:** numbered
agenda items (reorder/remove until minutes approved) that motions, resolutions,
documents and conflict declarations can name, a per-item outcome shown once
minutes are published, conflict removal and member view, agenda in the notice
email. **Legal holds** on documents, resolutions, yearly reports and meetings,
with a board list filterable by kind. **Elections:** set up, edit, cancel,
candidacies and nominations, result creating board terms, member view,
notifications. Also fixed a `board-terms.test.ts` setup timeout under load
(#831). Leftovers — every web UI, signatories, PRH submission, ballots — stay in
`docs/governance-worklog.md` and `remaining-work.md`.

### 2026-10-16 — Plugin registry own-repo move (`remaining-work.md` leftover)

`@tahti-player/plugin-registry` moved to
[janiluuk/tahti-plugin-registry](https://github.com/janiluuk/tahti-plugin-registry)
(`v0.1.0`), pinned by tag in tahti-player (tahti-player#872). `v0.1.0` adds
read validation: rows without a string `id`/`version`/`path` and boolean
`enabled` are skipped with a warning, nothing rewritten on disk. Storage keys,
paths and bootstrap order unchanged. Stale "in progress" guardrails removed
here and in tahti-player (#868). No leftovers.

### 2026-10-27 — Listen-session audience stats (tahti-player cross-repo batch 111)

Listen sessions now record coarse device labels (#883, in-repo `parseListenDevice`, no raw UA),
referrer host (#884), GeoLite city (#885) and furthest position (#886). New Studio routes
`/api/me/stats/audience` (browser / OS / device type / vendor / source / surface, #887, #892),
`/locations` (#888), `/loyalty` (#889), `/listening` (#893): shares only, names under 5 listens
fold into Other. A listener's own `/api/me/listening` across devices (#894), listen sessions in
the data export (#895), board `/api/admin/stats/listening` (#897). Landed together via #883.
Leftover: the fingerprint / IP hashes stay out of the export (product call).

### 2026-10-27 — Mikseri embed import (`mikseri-embed-import.md`)

Added a validated, authenticated collection-import route for artist-owned Mikseri tracks. It accepts a track ID, track page, or official track embed plus user-supplied metadata and explicit rights confirmation, then stores an `EMBED_ONLY` `URL_EMBED` sound with the `MIKSERI` provider. The API never fetches Mikseri pages or audio. Added the provider to the versioned import catalog, Prisma migration, shared DTO/parser coverage, route coverage, and coordinated Tahti Player UI contract. No leftovers.

### 2026-10-28 — Status reports silent live streams

New `live-streams` check in `runDependencyChecks` (`apps/api/src/lib/live-streams-check.ts`):
every `LIVE` channel with an open broadcast older than `LIVE_STREAM_GRACE_SECONDS` (120) must
have a variant playlist (`stream-mp3-192` / `stream-aac-320` / `stream-flac` `.m3u8`, not
`master.m3u8`) in the `HLS_MINIO_BUCKET` bucket updated within `LIVE_STREAM_STALE_SECONDS` (60).
Down lists each silent slug with how long; critical when Tahti Radio or a curated-rotation
channel is silent, otherwise degraded. Cached `LIVE_STREAMS_CHECK_CACHE_MS` (30 s); Prometheus
gauge `tahti_live_streams_silent`. Follows the 2026-10-28 incident where six LIVE channels had
no HLS output for ~8.5 h unnoticed. No leftovers.

### 2026-10-28 — Remove the legacy Next.js web app (`remove-next-web.md`)

Deleted `apps/web` after confirming every public host serves the tahti-player SPA. Also removed
everything only it used: CI/deploy web image builds and `:17777` health checks, compose/Swarm `web`
services, the app/wildcard/custom-domain Caddy blocks, turbo/vitest/Makefile/Dockerfile entries,
`copy-ffmpeg-core.mjs`, and the Next-only e2e smoke. Kept `@tahti/ui` (audio-edit panels),
`@tahti/addon-sdk`, `@tahti/api-client` and `/api/v1/custom-domain/resolve`. PR
[#1030](https://github.com/janiluuk/tahti-org/pull/1030). Leftovers in `remaining-work.md`.
Post-merge: confirm the deploy removed `tahti-stack-web-1`.

### 2026-10-28 — Orchestrator respawns LIVE channels lost across a restart (incident fix)

After the 2026-10-28 deploy, Tahti Radio / Tahti Selects stayed LIVE over a 404 HLS for ~8.5 h. Boot reconcile now respawns Liquidsoap for LIVE channels with an open broadcast whose container is gone (rotation template if curated items, else channel; sidecars untouched). `spawnLiquidsoapContainer` always checks Docker, so a stale in-memory entry no longer makes `/spawn` a silent no-op. The STREAM-005 watchdog treats missing segments as stale after a 120 s grace instead of skipping. [#1028](https://github.com/janiluuk/tahti-org/pull/1028). Leftover: what removed the containers during the deploy is unknown.

### 2026-11-02 — Next.js web removal confirmed; community stories done (`remove-next-web.md`, `community-stories.md`)

On vimage the production stack has no `tahti-stack-web-1` container any more (checked over ssh), so the
legacy web removal is complete. Community stories: the `ArtistPost.category` migration is live
(`GET /api/v1/community/stories` answers on production) and the web half shipped in tahti-player
(#1726, #1733, #1742). Follow-ups since: newest public track cover as the story image (#1035) and
`GET /api/v1/community/stories/:id` for reading a story in full (#1040).

### 2026-11-02 — Listening parties API folded (`listening-parties.md`)

Merged as #1029 and live on production (`GET /api/channels/:slug/listening-parties` answers;
the web half is tahti-player #1704). Request bodies stay validated in the handlers with the
OpenAPI spec typing responses only, like every other route. Later projects, not started:
server playout into the channel HLS output (instead of client-side playback), formats /
pre-orders / physical goods, and a party-only chat slow mode (tracked in tahti-player
`docs/todo/listening-party.md`).

### 2026-11-11 — Embed thumbnail proxy, event fields, public parties list

New API shapes the web client asked for (tahti-player `embed-covers-hardening.md`,
`event-calendar.md`, `listening-parties-discover.md`):

- `GET /api/v1/embeds/thumbnail?url=` → `{ thumbnailUrl }`. Public; SoundCloud and YouTube
  oEmbed, hearthis.at / Mixcloud / Spotify / Bandcamp through the existing provider-cover
  lookups. https pages on those hosts only (400 otherwise), 6 h in-process cache, own
  rate-limit tier (120/min per IP). Replaces the client's direct noembed.com calls.
- Events: `timezone` (IANA, nullable), `venueId` in / `venue { id, slug, name, city }` out
  (same pick rule as a sound's venue), `visibility` `PUBLIC | FANS`. FANS events show only to
  the host, accepted tags and active fan subscribers; never in `.ics` feeds; publishing one
  skips follower notifications and Mastodon/Bluesky posts. Migration
  `20261111150000_artist_event_timezone_venue_visibility`.
- `GET /api/v1/listening-parties?limit=` (1–50, default 20) → `{ items }` with the channel
  list's summary shape: LIVE first, then SCHEDULED soonest first, no canceled parties or
  suspended hosts.
- Admin sound list: contract test that `embedProvider` / `embedUri` / `embedSourceUrl` come
  back (they already did since #1096).

### 2026-11-22 — Album track order, board reorder, cached admin panels, stack smoke (#1128)

No todo file; one batch PR (https://github.com/janiluuk/tahti-org/pull/1128):

- Collections: every item has a 1-based `trackNumber` (owner, reorder and public views; the
  public one numbers visible items and keeps the album number under a NAME/TIME sort).
  Removes and past-the-end inserts renumber 1..n; migration
  `20261122120000_collection_track_order` renumbers existing gaps. Board routes
  `GET /api/admin/collections/:slug` and `PUT /api/admin/collections/:slug/reorder`
  (`{ itemIds }`, audited `COLLECTION_ADMIN_REORDER`). Web wiring lives in tahti-player.
- Admin dashboard: `/api/admin/stats/{queues,cron-runs,system-health}` reuse one result for
  `ADMIN_STATS_CACHE_SEC` (default 20 s) per process; cron-runs reads the newest run per job
  by index instead of loading the whole unpruned CronRun table. Left: CronRun has no retention.
- Upload-prepare and Google Drive titles go through `trackTitleFromFilename` (track number,
  own-artist prefix, site tags, `(1)` suffix dropped). The hearthis importer is in `tahti-cli`.
- Stack smoke workflow reads pnpm from `packageManager`; `stack-up.sh` no longer starts the
  removed `web` service.

### 2026-11-22 — CronRun retention sweep (#1134)

No todo file; one PR (https://github.com/janiluuk/tahti-org/pull/1134):

- `light-daily` gains a `cron-run-retention` sub-task (logged as its own CronRun row): deletes
  `admin.CronRun` rows older than `CRON_RUN_RETENTION_DAYS` (default 30) while always keeping
  the newest 20 runs of every job name, including names no longer in the manifest. 5,000 rows
  per `DELETE` (by primary key), looped per job. Uses the existing `(jobName, startedAt DESC)`
  index; no migration. Local bench: 300k rows → 196k deleted in 60 batches, ~0.6 s.
- Closes the "CronRun retention" row in `docs/remaining-work.md` (left open by #1128).

### 2026-11-23 — Session / RefreshToken retention sweep (#1136)

No todo file; one PR (https://github.com/janiluuk/tahti-org/pull/1136), item 9 (auth rows only) of the DB audit:

- `light-daily` gains an `auth-row-retention` sub-task (logged as its own CronRun row) with a
  grace period of `AUTH_ROW_GRACE_DAYS` (default 7). `RefreshToken` rows go only when every
  token in their family stopped working (revoked/rotated or expired) before the cutoff, so
  reuse detection keeps its retired tokens while the family can still mint. `Session` rows go
  when expired before the cutoff and no unrevoked refresh token on them expires at or after
  it (a refresh extends the session). 5,000 rows per `DELETE` by primary key. No migration.
- Rules: `docs/technical/worker-crons.md`. Raw event tables, `AuditLog` and the `expiresAt`
  indexes stay open in `docs/remaining-work.md`.

### 2026-11-23 — DB audit query and caching fixes (#1137)

`docs/todo/db-audit-query-fixes.md`; one PR (https://github.com/janiluuk/tahti-org/pull/1137), items 1, 2, 3, 4 and 8 of the DB audit. No response shape or schema changes:

- List endpoints (latest tracks, channel items, profile, public collection, smart link, liked
  tracks, artist library) count likes, comments, plays and downloads with
  `loadSoundEngagementCounts` (one `groupBy` per relation over the listed ids) instead of
  Prisma `_count`, which aggregated whole child tables. Local bench (200k ListenEvent):
  40 ms → 3 ms median. The track page keeps `_count`.
- `/metrics` reuses its platform and listen aggregates for `METRICS_CACHE_SEC` (60 s) per
  process via `cachedInProcess`, which `cachedAdminStat` now wraps.
- New to you: heard tracks via SQL `groupBy` (newest first, cap 5,000); per-user picks cached
  in Redis 5 min, gates and presigned URLs still per request.
- Top list ranks with `ORDER BY count LIMIT n` in SQL (ties by sound id); loved list is one
  `COUNT(DISTINCT userId)` query with `LIMIT`. Month, half-year, all-time and loved cache
  10 min; week 30 s.
- Admin chat KPI and timeseries, content stats and listening stats use `cachedAdminStat`;
  chat timeseries groups by UTC day in SQL; signed-in listeners is `COUNT(DISTINCT)`.
- Leftovers (listening-stats SQL rollup, per-dimension top lists, audit items 5, 7, 10) moved
  to `docs/remaining-work.md`.

### 2026-11-23 - DB audit indexes, pg_trgm search, redundant-index drops (#1138)

No todo file; one PR (https://github.com/janiluuk/tahti-org/pull/1138). Reference: `docs/technical/db-audit-2026-11-22.md`.

- New indexes: `ListenSession(startedAt)`, `ListenEvent(dedupeKey, playedAt DESC)`,
  `ReleaseTrack(soundId)`, `CollectionItem(soundId)`, `ChatMessage(createdAt)`,
  `ChatMessage(userId, createdAt)`, `Sound(isPublic, status, releasedAt DESC)`,
  `Session(expiresAt)`, `RefreshToken(expiresAt)`, raw partial
  `Download(soundId) WHERE countedAt IS NOT NULL`.
- Search: `pg_trgm` (`postgresqlExtensions`) with GIN trigram indexes on `Sound.title`,
  `User.username`, `User.displayName`, `Collection.name`. Tag search now matches
  `channel.lower_tags(tags) @> ARRAY[lower($1)]` on a raw GIN expression index;
  `db:migrate:test` also runs `prisma/raw-sql/lower-tags.sql`.
- Dropped 14 indexes duplicating a unique index or primary-key prefix.
- Every index build or drop on a large table is `CONCURRENTLY`, one statement per migration
  (Prisma wraps multi-statement files in a transaction); `migrations-schema.test.ts` enforces
  that and schema-qualified `CREATE INDEX ... ON` / `DROP INDEX`.
- Left in `docs/remaining-work.md`: the three `idx_scan`-gated drops and the lower-ranked
  index rows. Closes the "`Session` / `RefreshToken` `expiresAt` indexes" row from #1136.

### 2026-11-23 - Album title cleanup v2 (#1140)

Todo `album-track-title-cleanup.md` stays open for the production run. Follow-up to #1130 after
the first production dry run (https://github.com/janiluuk/tahti-org/pull/1140).

- Credits naming the artist among others (`,`, `x`, `&`, `feat.`, `ft.`, `vs`) match;
  the others become `Title (with A & B)` unless the title names them.
- A trailing LP/EP is optional when matching album names (`albumKey`).
- Album order is a stable merge: unnumbered items stay right after the item they follow.
- `--create-missing` makes a private (DRAFT) collection per album with no collection, newest of
  a duplicate only, through `apps/api/src/lib/create-collection.ts` (now shared with
  `POST /api/me/collections`). Backup v2 records them; `--restore` deletes them while untouched.

### 2026-11-23 - Yaniho album titles cleaned on production

Ran `clean-album-track-titles.ts yaniho --create-missing` (#1130 + v2 #1140) on production after a dry run: titles in Don't Turn Away From Love LP, Sisufuzz LP and Revitalize LP now read as the track title (collaborators as `(with ...)`), no positions moved; new private albums "Euphorizer LP" (24 tracks, #2-#29 in order) and "Descension LP" (1 track) for the artist to review and publish. A second run finds nothing to change. Left on purpose: two older "Euphorizer LP - 17 - Hysterizer" uploads (in Sets / Tracks) and a second "Sisufuzz LP - 05" upload in Tracks. Backup: `/srv/tahti/backups/yaniho-album-titles-before-apply.json` (`--restore <file> --apply` undoes it).

### 2026-11-23 - Artist page block visibility saved on the channel (#1143)

No todo file (single PR). https://github.com/janiluuk/tahti-org/pull/1143

- `Channel.artistBlockVisibilityJson` (schema-qualified migration), `ARTIST_PAGE_BLOCK_IDS` +
  `ArtistBlockVisibilitySchema` in `@tahti/shared`.
- `PATCH /api/me/channel/visual` takes `artistBlockVisibility` (strict block ids, booleans,
  null clears); the owner visual and `GET /api/channels/:slug` return
  `artistBlockVisibilityJson`, so visitors of `/u/<username>` see the artist's hidden blocks.
- Player side: tahti-player reads the channel value first and uploads an owner's local copy once.

## 2026-11-24 - Finnish music news and Helsinki events importers

Worker jobs (dist lane): `import-music-news` hourly pulls Konekellari, Soundi,
Rumba, Inferno and Kaaoszine RSS into `NewsPost` drafts (headline, ≤280-char
plain excerpt, link back; review in Admin → News). `import-helsinki-music-events`
every 6 h imports upcoming Helsinki Linked Events music events (yso:p1808,
single events only, CC BY 4.0 attribution) as DRAFT `ArtistEvent`s hosted by
the `tahti` account. `(sourceKey|externalSource, externalId)` uniques prevent
duplicates (migration 20261124020000).

## 2026-12-02 - API query and cache follow-ups from the DB audit; peaks in track lists folded (`feat/n37-orgperf`)

Original file: `peaks-in-track-lists.md` (plus the DB audit rows in `remaining-work.md`).

- `/api/admin/stats/listening` sums minutes per channel in one `SUM(GREATEST(...)) GROUP BY "channelId"` query instead of loading up to 500k `ListenSession` rows; listens are no longer capped at 500k.
- `buildTopListsByDimension` ranks per content type / genre with `ROW_NUMBER() OVER (PARTITION BY bucket ...)` so only each bucket's winners leave Postgres.
- Redis caches: `/api/discover/latest-tracks` rows and counts 30 s (playback gating stays per viewer), each `/api/sitemap/*.xml` 1 h, `/api/v1/stats` 5 min. All fall back to the database without Redis. `src/test/real-redis.ts` lets a test use the real REDIS_URL Redis for hit/miss checks.
- Peaks: `GET /api/v1/radio/recently-played` (since #1159) and `GET /api/me/collections/:slug` already returned `peaks`; tests now assert it. `/api/me/feed` moved to `remaining-work.md`.

## 2026-12-12 — Events import: 15+ music only, Konekellari + Klubitus

- Linked Events import reads `audience` and `audience_max_age`: events whose whole audience is children/families/school pupils (`yso:p4354`, `yso:p13050`, `yso:p16485`, `espoo:a1`) or capped under 15 are dropped, and children's programme words count inside Finnish compounds (Musiikkisatuhetki, Jamkids). Refresh sweeps already-imported rows with the same check.
- New daily sources (same cron job, after Facebook): Konekellari's public `wp-json/konekellari/v1/events` + `/venues` (`externalSource: konekellari`) and Klubitus.org week pages + event pages, 9 weeks ahead, max 80 pages a run, age limit under 15 skipped (`klubitus`). `eventUrl` links to the source page. Shared create/refresh/dedupe lives in `apps/worker/src/lib/external-event-upsert.ts` (Facebook uses it too).
- Checked and not added: Turku Linked Events hosts no longer resolve; VisitTampere's old API is gone (Tampere's calendar runs on eventz.today with no public API); Kauniainen division has ~1 music event (set `LINKED_EVENTS_DIVISIONS` to add it).
