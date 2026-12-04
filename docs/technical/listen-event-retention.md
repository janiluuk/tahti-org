# Raw listen and download retention: design (2026-12-04)

The windows were settled in Next 40 (`docs/DECISIONS.md`): `ListenEvent` and
`ListenSession` 90 days, `Download` 180 days. The sweep was not built because
deleting by age alone breaks three things that read these rows. This page
says what each one needs and the order to build in. Nothing here is built yet.

## Who reads the rows, and how far back

| Reader                                                                                         | Table                | Window it needs                                                                  | What age-only deletion would break                                                                                           |
| ---------------------------------------------------------------------------------------------- | -------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Annual grants (`packages/ledger/src/run.ts`, `grant-preview.ts`)                               | `Download` (counted) | The whole fiscal year, read after it ends, until that year's disbursements exist | A 180-day sweep in, say, March would remove January to September of last year before the board runs the grant: wrong payouts |
| Pattern detection (`pattern-detection.ts`) and the download fraud scan                         | `Download`           | 30 days (`PATTERN_SCAN_LOOKBACK_MS`)                                             | Nothing                                                                                                                      |
| All-time charts and Studio all-time stats (`apps/api/src/lib/top-lists.ts`, period `all_time`) | `ListenEvent`        | Forever                                                                          | "Most played" would quietly turn into "most played in the last 90 days"                                                      |
| Track insights, listen time, listener map (`track-insights.ts`, `listen-audience.ts`)          | `ListenSession`      | 7 days, 30 days and all time                                                     | The all-time view would show 90 days                                                                                         |

## Design

1. **Roll up before deleting.** A daily rollup table
   `SoundListenDaily (soundId, day, listens, listenSeconds, countryCode?)`
   written by the same worker job just before its delete step, for the day
   that is about to leave the window. All-time and long-range stats read
   `rollup + raw rows newer than the window`, so totals never drop.
   `ListenSession` rolls into the same table (`listenSeconds`).
2. **`Download` keeps grant years whole.** The sweep only deletes a row when
   it is older than 180 days **and** its fiscal year already has
   `GrantDisbursement` rows (the grant was run). An undisbursed year is never
   touched, however old. Grant appeals look at disbursements, not raw rows.
3. **Delete in batches, newest-first guard.** At most 50,000 rows per table
   per run, oldest first, inside the `light-daily` lane after
   `chat-removed-retention`. A `--dry-run` flag (and `tahti-ops` wrap) prints
   what would go.
4. **Switch per table.** `LISTEN_EVENT_RETENTION_DAYS`,
   `LISTEN_SESSION_RETENTION_DAYS`, `DOWNLOAD_RETENTION_DAYS`; unset means
   "do not delete", so the job ships dark and is turned on one table at a
   time after the rollup has run for a week and the numbers match.

## Build order

1. Rollup table + daily writer, no deletes; a test that all-time chart counts
   are equal with and without the rollup.
2. Readers switch to `rollup + recent raw` (charts, Studio stats).
3. `ListenEvent` / `ListenSession` sweep behind the env switches.
4. `Download` sweep with the disbursement guard.

## Not covered

`SmartLinkClick`, `RadioPlayLog` and `NewsletterSend` (180 days) have no
long-range readers today and can use the plain age sweep with the same
batch size and env switch.
