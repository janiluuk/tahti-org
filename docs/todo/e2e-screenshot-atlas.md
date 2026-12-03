# E2E screenshot atlas + richer fixture data

Status: **partial** — step 1 (richer seed data) done 2026-12-02; capture + Atlas page open

Note (2026-10-28): `apps/web` was removed, so the capture scripts below target
a UI that no longer exists and the "page inside `apps/web`" option is gone.
Captures of the live app need the tahti-player SPA.

Note (2026-12-02): `scripts/capture-e2e-screenshots.mjs`,
`capture-mobile-screenshots.mjs` and the other capture scripts were deleted
(they drove the removed Next client). `apps/api/scripts/seed-e2e-screenshots.ts`
stays. A new capture tool belongs in tahti-player.

## Ask (from Jani, 2026-09-22)

- Re-run the e2e screenshot capture with richer seed data so every screen
  shows realistic/full content (no empty states) instead of the current thin
  demo fixtures.
- Capture at **1280px width** (current scripts capture at whatever the
  existing viewport list is — check `scripts/capture-e2e-screenshots.mjs`
  and `scripts/capture-mobile-screenshots.mjs`; confirm current widths and
  add/adjust a 1280 viewport).
- Modify the capture script so screenshots are also published to a
  **"Tahti Atlas" page** — a persistent gallery (likely a Claude Artifact,
  since this repo has no existing "atlas" concept — grepped, nothing found)
  where Jani can leave comments on each screenshot that persist across
  sessions.
- Workflow: Jani comments on each screen in the Atlas page → Claude reads
  those comments back in a later session (via `ArtifactComments` or
  `Artifact` read) and relays/applies the commentary here.

## Open questions to resolve before implementing

- "Tahti Atlas" doesn't exist yet anywhere in the repo or docs — confirm
  with Jani whether this should be:
  - a Claude Artifact (HTML gallery, one screenshot per section, using the
    `db`/`comments` capability so comments persist and are readable via
    `ArtifactComments`), published fresh each capture run, **or**
  - a page inside `apps/web` (e.g. `/admin/...`) with its own comment
    storage in Postgres.
  - Given "so I can comment them persistently and copy the commentary back
    here" strongly suggests the Artifact route (comments land in
    `ArtifactComments`, readable by Claude directly) — default to that
    unless told otherwise.
- Confirm 1280px replaces or supplements the existing capture widths (check
  `docs/e2e-screenshots/` and `docs/e2e-screenshots-mobile/` for current
  dimensions before assuming).

## Rough plan

1. ~~Beef up the screenshots seed with more realistic volume per entity.~~
   Done: `pnpm --filter @tahti/api seed:e2e screenshots`
   (`apps/api/scripts/e2e-seed/screenshots-extras.ts`) adds 12 listener
   accounts (follows, likes, comments, 90 listen sessions, listen events),
   4 more artists with channels, 10 more published releases, a
   "Northern Frequencies" show series with 6 episodes plus 4 mixes, and
   published grants for the previous two years. The seed runs on its own;
   it does not need a capture script.
2. Add/adjust a 1280px desktop viewport in
   `scripts/capture-e2e-screenshots.mjs` (and confirm mobile script is
   unaffected).
3. After capture, publish (or update) an Artifact gallery page listing every
   captured screenshot (grouped by journey/category, per
   `docs/e2e-screenshots/` structure), with the artifact's `comments`
   capability enabled.
4. Document the round-trip: Jani comments in the Atlas → next session reads
   comments via `ArtifactComments` and reports/applies them here.

See `docs/testing.md` and `docs/e2e-screenshots/` for current capture
conventions before changing the scripts.
