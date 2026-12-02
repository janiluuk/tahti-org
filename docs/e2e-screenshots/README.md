# E2E screenshots (archive)

Full-page captures of the removed Next.js web app (`apps/web`). The capture
scripts (`scripts/capture-e2e-screenshots.mjs`, `capture-mobile-screenshots.mjs`,
`demo-live-screenshots.mjs`, `e2e-screenshots.sh`, `stack-screenshots.sh`) and the
Playwright journeys under `tests/e2e/**/*.mjs` drove that client and were retired
on 2026-12-02. The PNGs here are no longer regenerated; captures of the live
app belong with the tahti-player SPA.

**Canonical location:** agents must **not** copy these into `website/` — the
marketing site (`website/`) is off limits unless the user explicitly requests it
(see `.cursor/rules/website-off-limits.mdc`).

## Layout

| Folder                                                    | Content                                                        |
| --------------------------------------------------------- | -------------------------------------------------------------- |
| `public/`, `free/`, `member/`, `artist/`, `admin/`        | Per-route captures by role (`manifest.json` maps route → file) |
| `{anonymous,listener,artist,admin}/journey/{light,dark}/` | Category journeys at 3440×1440, light and dark                 |

## Fixture credentials

`apps/api/scripts/seed-e2e-screenshots.ts` still seeds these accounts; CI's
user-journey job uses them for the API-only persona checks.

| Role                      | Email                              | Password               |
| ------------------------- | ---------------------------------- | ---------------------- |
| Artist                    | `screenshot-artist@e2e.tahti.live` | `screenshot-demo-pass` |
| Member                    | `screenshot-fan@e2e.tahti.live`    | `screenshot-demo-pass` |
| Free listener             | `screenshot-free@e2e.tahti.live`   | `screenshot-demo-pass` |
| Board admin               | `screenshot-board@e2e.tahti.live`  | `screenshot-demo-pass` |
| Fresh artist (no channel) | `screenshot-fresh@e2e.tahti.live`  | `screenshot-demo-pass` |

Username: `screenshot-demo` · Collection: `demo-mixes` · Smart link: `northern-lights-ep`
