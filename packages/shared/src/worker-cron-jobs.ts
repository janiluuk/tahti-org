// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

/** Repeatable BullMQ cron jobs — single manifest for worker, API admin, and runbooks.
 * Most jobs use a standard cron `pattern` (minute granularity at best). A job that
 * genuinely needs sub-minute cadence sets `everyMs` instead — BullMQ's `repeat.every`
 * accepts a millisecond interval directly, bypassing cron's one-minute floor. */
export interface CronJobSpec {
  name: string
  pattern?: string
  everyMs?: number
  jobId: string
  description: string
  /** Dispatcher jobs run several independent tasks in one tick. Each task is
   * logged to CronRun under its own name (so /admin/crons keeps per-task history)
   * and one task failing never stops the others. */
  subTasks?: string[]
}

/** Per-task view of the manifest: dispatchers expand into their sub-tasks. */
export function cronTaskNames(spec: CronJobSpec): string[] {
  return spec.subTasks ?? [spec.name]
}

export const WORKER_CRON_JOBS: CronJobSpec[] = [
  {
    name: 'media-minute-tick',
    pattern: '* * * * *',
    jobId: 'media-minute-tick-cron',
    description:
      'Every minute (media lane): STREAM-005 restart Liquidsoap when HLS segments are stale, switch Tahti Radio to a booked artist live source at slot boundaries, bootstrap fallback-enabled artist channels into a running 24/7 container',
    subTasks: ['channel-watchdog', 'radio-slot-switchover', 'channel-fallback-reconciler'],
  },
  {
    name: 'light-minute-tick',
    pattern: '* * * * *',
    jobId: 'light-minute-tick-cron',
    description:
      'Every minute (light lane): M20 free-tier live cap tick, M34 notify followers when a scheduled post crosses its publishAt, end live shows whose encoder did not reconnect in time',
    subTasks: ['broadcast-cap-tick', 'post-publish-notify', 'broadcast-reconnect-expiry'],
  },
  {
    name: 'media-ten-minute-tick',
    pattern: '*/10 * * * *',
    jobId: 'media-ten-minute-tick-cron',
    description:
      'Every 10 min (media lane): remove orphaned recorder/fingerprint sidecar containers (see services/orchestrator/src/sidecar-cleanup.ts), refresh the local sound fallback cache for Liquidsoap (STREAM-009), prune stale hls-live MinIO objects past the live window (backstop for the bucket ILM policy in minio-lifecycle.ts), re-queue transcodes for uploads stuck PENDING for an hour with no job left; check every track in a rotation still has its audio and take a missing one out of rotation',
    subTasks: [
      'sidecar-cleanup',
      'sound-fallback-cache-sync',
      'hls-live-prune',
      'sweep-stuck-sound-transcodes',
      'rotation-audio-audit',
    ],
  },
  {
    name: 'monthly-ledger-rollup',
    pattern: '0 2 2 * *',
    jobId: 'monthly-ledger-rollup-cron',
    description: 'Monthly ledger rollup (2nd of month, 02:00 UTC)',
  },
  {
    name: 'annual-grant-calc',
    pattern: '0 3 1 3 *',
    jobId: 'annual-grant-calc-cron',
    description: 'Annual grant calculation (1 March, 03:00 UTC)',
  },
  {
    name: 'hls-minio-sync',
    // A once-a-minute cadence left the public manifest (a ~16s sliding window —
    // segments=4 × segment_duration=4s in the Liquidsoap template) fully stale
    // and fully consumed for ~44 of every 60 seconds: confirmed live in
    // production by polling the manifest's Last-Modified header, which only
    // advanced exactly once per minute, causing every listener to hit dead air
    // for the majority of each cycle. 4s matches the segment cadence so the
    // manifest never runs dry between syncs.
    everyMs: 4000,
    jobId: 'hls-minio-sync-cron',
    description: 'STREAM-001: mirror live HLS segments from volume to MinIO hls-live bucket',
  },
  {
    name: 'listening-party-announce',
    // Track starts are announced in chat; a minute's cron floor would post
    // "Now playing" up to a minute late.
    everyMs: 15_000,
    jobId: 'listening-party-announce-cron',
    description:
      'Post "Now playing n/N · Title" in the host channel chat when a live listening party moves to a new track (once per track)',
  },
  {
    name: 'listening-party-reminders',
    pattern: '* * * * *',
    jobId: 'listening-party-reminders-cron',
    description:
      'Tell listeners who asked to be reminded that a listening party just started (once per party)',
  },
  {
    name: 'hls-caddy-egress-sync',
    pattern: '* * * * *',
    jobId: 'hls-caddy-egress-sync-cron',
    description: 'STREAM-006: aggregate Caddy HLS access log bytes into Redis (edge worker only)',
  },
  {
    name: 'weekly-monday',
    pattern: '0 0 * * 1',
    jobId: 'weekly-monday-cron',
    description: 'Monday 00:00 UTC: reset weekly broadcast counters, then re-draw Tahti Selects',
    subTasks: ['weekly-broadcast-reset', 'tahti-selects-weekly-draw'],
  },
  {
    name: 'fan-sub-daily',
    pattern: '0 4 * * *',
    jobId: 'fan-sub-daily-cron',
    description:
      'M19 daily 04:00 UTC: Stripe Connect payouts, expire lapsed subs, cancel subs of deleted accounts',
    subTasks: ['fan-sub-payout', 'fan-sub-expire', 'fan-subscriber-purge'],
  },
  {
    name: 'membership-daily',
    pattern: '0 7 * * *',
    jobId: 'membership-daily-cron',
    description:
      'M1 daily 07:00 UTC: renewal reminder emails, then lapse memberships past the window',
    subTasks: ['membership-renewal-reminder', 'membership-lapse'],
  },
  {
    name: 'media-daily-sweeps',
    pattern: '0 3 * * *',
    jobId: 'media-daily-sweeps-cron',
    description:
      'Daily 03:00 UTC: backfill missing editorPeaks (PERF-04), delete stem output past its 7-day retention, delete copies of background videos nothing shows any more, report (or with BACKDROP_ORIGINALS_SWEEP=apply delete) unused backdrop originals older than 30 days, transcode up to 5 shown background videos missing renditions',
    subTasks: [
      'sweep-editor-peaks-backfill',
      'sweep-expired-stems',
      'backdrop-video-cleanup',
      'backdrop-originals-sweep',
      'backdrop-video-backfill',
    ],
  },
  {
    name: 'light-daily',
    pattern: '30 5 * * *',
    jobId: 'light-daily-cron',
    description:
      'Daily 05:30 UTC (light lane): M18 sync Tor exit CIDRs to Redis, then M18 download velocity fraud scan, then engagement pattern detection (batch accounts / even intervals / network clusters / reciprocal rings), then roll recurring LiveShowSeries forward (generate missing ScheduledLiveShow occurrences up to each series’ horizon), then fill missing covers on embedded sounds (provider art, else an artwork preset; 100 oldest per run), then write missing image renditions, then delete ImageOriginal rows whose cropped image is gone and stored originals no row uses (older than a day), then prune CronRun history past CRON_RUN_RETENTION_DAYS (default 30), keeping the newest 20 runs per job, then delete Session and RefreshToken rows dead for more than AUTH_ROW_GRACE_DAYS (default 7), then delete read non-sticky Notification rows older than NOTIFICATION_READ_RETENTION_DAYS (default 180), then delete ChatMessage rows with removedAt older than CHAT_REMOVED_RETENTION_DAYS (default 30), then count SmartLinkClick and RadioPlayLog rows past SMART_LINK_CLICK_RETENTION_DAYS / RADIO_PLAY_LOG_RETENTION_DAYS (default 180) and delete them only when EVENT_RETENTION_APPLY=1',
    subTasks: [
      'tor-exit-list-sync',
      'download-fraud-scan',
      'pattern-fraud-scan',
      'live-show-recurrence-generate',
      'embed-cover-backfill',
      'image-renditions-backfill',
      'image-originals-cleanup',
      'cron-run-retention',
      'auth-row-retention',
      'notification-read-retention',
      'chat-removed-retention',
      'event-retention',
    ],
  },
  {
    name: 'weekly-recap',
    pattern: '0 16 * * 0',
    jobId: 'weekly-recap-cron',
    description:
      'Sunday 16:00 UTC: weekly recap email to artists who opted in (plays, downloads, followers, fan money)',
  },
  {
    name: 'mention-digest',
    pattern: '0 18 * * *',
    jobId: 'mention-digest-cron',
    description: 'M15: daily @-mention notification digest (18:00 UTC)',
  },
  {
    name: 'listen-session-close',
    pattern: '*/3 * * * *',
    jobId: 'listen-session-close-cron',
    description: 'Close ListenSessions that stopped pinging (listen-time tracking)',
  },
  {
    name: 'jam-session-expire',
    pattern: '20 * * * *',
    jobId: 'jam-session-expire-cron',
    description:
      'End Tahti Jams whose host has pushed no state for six hours and tell connected guests (20 min past the hour)',
  },
  {
    name: 'revelator-royalty-sync',
    pattern: '0 4 5 * *',
    jobId: 'revelator-royalty-sync-cron',
    description: 'M7: pull Revelator royalty reports for prior month (5th, 04:00 UTC)',
  },
  {
    name: 'missed-live-show-scan',
    pattern: '5 * * * *',
    jobId: 'missed-live-show-scan-cron',
    description:
      'Flag ScheduledLiveShows whose start time passed with no Broadcast, notify the board (5 min past the hour)',
  },
  {
    name: 'playable-audio-audit',
    pattern: '23 * * * *',
    jobId: 'playable-audio-audit-cron',
    description:
      'Check every ready track still has its audio file in storage; take missing ones out of play and back to radio audition (hourly at :23)',
  },
  {
    name: 'internet-radio-now-playing-sync',
    pattern: '*/10 * * * *',
    jobId: 'internet-radio-now-playing-sync-cron',
    description:
      "Refresh cached now-playing title for users' added internet radio stations whose host has a scraper (every 10 min)",
  },
  {
    name: 'import-music-news',
    pattern: '17 * * * *',
    jobId: 'import-music-news-cron',
    description:
      'Hourly: import new stories from Finnish music news feeds (Konekellari, Soundi, Rumba, Inferno, Kaaoszine, Mesta.net, Noise.fi, Metalliluola, Jazzrytmit, Radio Helsinki, Yle) into the public news feed shown on Discover (drafts in Admin → News when NEWS_IMPORT_PUBLISH is off)',
  },
  {
    name: 'import-helsinki-music-events',
    pattern: '35 3 * * *',
    jobId: 'import-helsinki-music-events-cron',
    description:
      "Daily 03:35, each source on its own so one failing never stops the rest: club nights from Konekellari's public events API and Klubitus.org (9 weeks ahead), Facebook Page events when FACEBOOK_EVENT_PAGES + FACEBOOK_GRAPH_TOKEN are set, and upcoming concerts and gigs for listeners 15+ in Helsinki, Espoo and Vantaa (the cities' open Linked Events APIs incl. Espoo's own, CC BY 4.0; LINKED_EVENTS_DIVISIONS / LINKED_EVENTS_KEYWORDS / LINKED_EVENTS_ESPOO_API) as published events hosted by the Tahti account (drafts when EVENTS_IMPORT_PUBLISH is off), skipping exhibitions, courses and multi-day runs, best-ranked first under one HELSINKI_EVENTS_PER_RUN cap (default 400) with multi-night runs and other cities' copies folded into one listing, move rescheduled ones and cancel or drop ones the city cancelled or deleted",
  },
  {
    name: 'ai-dj',
    pattern: '*/20 * * * *',
    jobId: 'ai-dj-cron',
    description:
      'Every 20 min while Admin → Radio → AI DJ is on: write talk segments (track intros, new releases, shows, artist facts, station ID, request shoutouts) for the chosen platform stations from real Tahti data with the local LLM (AI_DJ_LOCALAI_HOSTS), drop any that name links or claims not in the facts, then voice approved ones with TTS',
    subTasks: ['ai-dj-generate', 'ai-dj-render'],
  },
]
