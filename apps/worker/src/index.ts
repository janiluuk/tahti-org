// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { Worker } from 'bullmq'
import { prisma } from '@tahti/db'
import { runAnnualGrantCalc } from '@tahti/ledger'
import { processTranscodeJob } from './jobs/transcode.js'
import { processEncodeStreamingCopyJob } from './jobs/encode-streaming-copy.js'
import { processTranscodeVersionJob } from './jobs/transcode-version.js'
import { processRenderSoundEditJob } from './jobs/render-sound-edit.js'
import { processRenderAnnouncementTrimJob } from './jobs/render-announcement-trim.js'
import { processOpenThemePullRequestJob } from './jobs/open-theme-pull-request.js'
import { processSeparateStemsJob } from './jobs/separate-stems.js'
import { processMasterSoundJob, processMasteringPreviewRetentionJob } from './jobs/master-sound.js'
import { processSweepExpiredStemsJob } from './jobs/sweep-expired-stems.js'
import { processTranscodeBackdropVideoJob } from './jobs/transcode-backdrop-video.js'
import { processBackdropVideoBackfill } from './jobs/backdrop-video-backfill.js'
import { processBackdropOriginalsSweep } from './jobs/backdrop-originals-sweep.js'
import { processBackdropVideoCleanup } from './jobs/backdrop-video-cleanup.js'
import { processLiveShowRecurrenceJob } from './jobs/live-show-recurrence.js'
import { processEmbedCoverBackfillJob } from './jobs/embed-cover-backfill.js'
import { processImageRenditionsBackfillJob } from './jobs/image-renditions-backfill.js'
import { closeSharedRedis } from './lib/redis.js'
import { processImageOriginalsCleanupJob } from './jobs/image-originals-cleanup.js'
import { processCronRunRetentionJob } from './jobs/cron-run-retention.js'
import { processAuthRowRetentionJob } from './jobs/auth-row-retention.js'
import { processNotificationReadRetentionJob } from './jobs/notification-read-retention.js'
import { processEventRetentionJob } from './jobs/event-retention.js'
import { processAiDjGenerateJob, processAiDjQueueJob, processAiDjRenderJob } from './jobs/ai-dj.js'
import { processChatRemovedRetentionJob } from './jobs/chat-removed-retention.js'
import { processMissedLiveShowScanJob } from './jobs/missed-live-show-scan.js'
import { processBackfillEditorPeaksJob } from './jobs/backfill-editor-peaks.js'
import { processSweepEditorPeaksBackfillJob } from './jobs/sweep-editor-peaks-backfill.js'
import { processBackfillReleaseTrackPeaksJob } from './jobs/backfill-release-track-peaks.js'
import { processTranscodeReleaseTrackJob } from './jobs/transcode-release-track.js'
import { processFingerprintReleaseTrackJob } from './jobs/fingerprint-release-track.js'
import { processTranscodeReleaseTrackVersionJob } from './jobs/transcode-release-track-version.js'
import { processMixcloudUploadJob } from './jobs/mixcloud-upload.js'
import { processCloudImportGoogleDriveJob } from './jobs/cloud-import-google-drive.js'
import { processSoundcloudImportJob } from './jobs/soundcloud-import.js'
import { processHearthisImportJob } from './jobs/hearthis-import.js'
import { processHearthisEmbedLocalizationJob } from './jobs/hearthis-embed-localize.js'
import { processNewsletterDispatch } from './jobs/newsletter-dispatch.js'
import { processSoundBroadcastJob } from './jobs/sound-broadcast.js'
import { processFinalizeBroadcastRecordingJob } from './jobs/finalize-broadcast-recording.js'
import { processMonthlyLedgerRollup } from './jobs/monthly-ledger-rollup.js'
import {
  processBroadcastCapTick,
  processBroadcastReconnectExpiry,
  processWeeklyBroadcastReset,
} from './jobs/broadcast-cap.js'
import { processTahtiSelectsDrawJob } from './jobs/tahti-selects-draw.js'
import { processFanSubPayoutsJob } from './jobs/fan-sub-payout.js'
import { processFanSubExpire } from './jobs/fan-sub-expire.js'
import { processFanSubscriberPurgeJob } from './jobs/fan-subscriber-purge.js'
import { processSocialPostDispatchJob } from './jobs/social-post-dispatch.js'
import { processDownloadFraudScanJob } from './jobs/download-fraud-scan.js'
import { processPatternFraudScanJob } from './jobs/pattern-fraud-scan.js'
import { processTorExitListSyncJob } from './jobs/tor-exit-list-sync.js'
import { processInternetRadioNowPlayingSyncJob } from './jobs/internet-radio-now-playing-sync.js'
import { processPlayableAudioAuditJob } from './jobs/playable-audio-audit.js'
import { processRotationAudioAuditJob } from './jobs/rotation-audio-audit.js'
import { processImportMusicNewsJob } from './jobs/import-music-news.js'
import { processImportHelsinkiMusicEventsJob } from './jobs/import-helsinki-music-events.js'
import { processImportFacebookPageEventsJob } from './jobs/import-facebook-page-events.js'
import { processImportClubEventsJob } from './jobs/import-club-events.js'
import { processImportIcsEventsJob } from './jobs/import-ics-events.js'
import { processSweepImportedEventClutterJob } from './jobs/sweep-imported-event-clutter.js'
import { processImportDiscordEventsJob } from './jobs/import-discord-events.js'
import {
  processMembershipLapseJob,
  processMembershipRenewalJob,
} from './jobs/membership-lifecycle.js'
import { processMentionDigestJob } from './jobs/mention-digest.js'
import { processWeeklyRecaps } from './lib/weekly-recap.js'
import { processPostPublishNotifyJob } from './jobs/post-publish-notify.js'
import { processListeningPartyAnnounceJob } from './jobs/listening-party-announce.js'
import { processListeningPartyPlayoutJob } from './jobs/listening-party-playout.js'
import { processListeningPartyRemindersJob } from './jobs/listening-party-reminders.js'
import { processListenSessionCloseJob } from './jobs/listen-session-close.js'
import { expireAbandonedJams } from './jobs/jam-session-expire.js'
import { processRevelatorDeliverJob } from './jobs/revelator-deliver.js'
import { processHearthisExportJob } from './jobs/hearthis-export.js'
import { processRevelatorRoyaltySyncJob } from './jobs/revelator-royalty-sync.js'
import { processChannelWatchdogJob } from './jobs/channel-watchdog.js'
import { processRadioSlotSwitchoverJob } from './jobs/radio-slot-switchover.js'
import { processChannelFallbackReconcilerJob } from './jobs/channel-fallback-reconciler.js'
import { processSidecarCleanupJob } from './jobs/sidecar-cleanup.js'
import { processHlsLivePruneJob } from './jobs/hls-live-prune.js'
import { processHlsMinioSyncJob } from './jobs/hls-minio-sync.js'
import { processHlsCaddyEgressSyncJob } from './jobs/hls-caddy-egress-sync.js'
import {
  processSoundFallbackCacheSyncJob,
  processWarmSoundFallbackCacheJob,
} from './jobs/sound-fallback-cache.js'
import { runWithCronLog } from './lib/cron-run.js'
import { runCronTasks } from './lib/cron-tasks.js'
import { isKnownWorkerLane, jobNamesForLanes } from '@tahti/shared'
import {
  registerWorker,
  heartbeat,
  recordJobEvent,
  resolveWorkerName,
  pruneStaleWorkers,
  listWorkers,
} from './lib/worker-registry.js'
import { createLaneCoverage, laneForJob } from './lib/lane-coverage.js'
import { JOB_RETENTION } from './lib/job-retention.js'
import { handOffToOtherLane, isJobInLanes } from './lib/lane-handoff.js'
import { markSoundTranscodeFailed } from './lib/sound-transcode-failed.js'
import { processSweepStuckSoundTranscodesJob } from './jobs/sweep-stuck-sound-transcodes.js'
import { startFfmpegWatchdog } from './lib/ffmpeg-watchdog.js'
import { redisConnectionFromUrl } from '@tahti/shared'

const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379'

const connection = redisConnectionFromUrl(REDIS_URL)

// --queues=media,dist — restricts this process to job names in those lanes
// (see packages/shared/src/worker-job-lanes.ts). Every container in
// infra/docker-stack.yml passes this so e.g. the 256MB worker-edge-log
// container never gets handed a 4GB ffmpeg transcode job. Omit entirely (as
// local dev / `pnpm dev` does) to process every job name, unfiltered.
const queuesArg = process.argv.find((a) => a.startsWith('--queues='))
const requestedLanes = queuesArg
  ? queuesArg
      .slice('--queues='.length)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  : []
const allowedJobNames = jobNamesForLanes(requestedLanes)

// --fallback-lanes=transcode — lanes this process may run when no live worker
// covers them (heartbeat older than LIVE_WORKER_MAX_AGE_MS or none at all).
// Without it a lane whose only worker died hands its jobs back and forth
// forever and uploads sit in "processing". Only give it to workers sized for
// that lane's jobs. WORKER_FALLBACK_LANES does the same from the environment.
const fallbackArg =
  process.argv.find((a) => a.startsWith('--fallback-lanes='))?.slice('--fallback-lanes='.length) ??
  process.env.WORKER_FALLBACK_LANES ??
  ''
const fallbackLanes = new Set(
  fallbackArg
    .split(',')
    .map((s) => s.trim())
    .filter(isKnownWorkerLane),
)
if (fallbackLanes.size > 0) {
  console.log(`[worker] takes over lanes with no live worker: ${[...fallbackLanes].join(',')}`)
}
const laneCoverage = createLaneCoverage({ listWorkers })
const takeoverLogged = new Map<string, number>()

function alertOncePerMinute(lane: string, message: string) {
  const last = takeoverLogged.get(lane) ?? 0
  if (Date.now() - last < 60_000) return
  takeoverLogged.set(lane, Date.now())
  console.error(message)
}

async function takesOver(jobName: string): Promise<boolean> {
  const lane = laneForJob(jobName)
  if (!lane || (await laneCoverage.isLaneCovered(lane))) return false
  if (!fallbackLanes.has(lane)) {
    alertOncePerMinute(
      lane,
      `[worker] ALERT lane "${lane}" has no live worker; ${jobName} jobs are waiting (start a worker with --queues=${lane} or give one --fallback-lanes=${lane})`,
    )
    return false
  }
  alertOncePerMinute(
    lane,
    `[worker] ALERT lane "${lane}" has no live worker; ${WORKER_NAME} runs its jobs as fallback`,
  )
  return true
}
if (requestedLanes.length > 0) {
  console.log(
    `[worker] lane filter active: ${requestedLanes.join(',')} (${allowedJobNames.size} job names)`,
  )
}

const WORKER_NAME = resolveWorkerName()
const WORKER_LANES = requestedLanes.length > 0 ? requestedLanes : ['all']
const HEARTBEAT_MS = 20_000
const PRUNE_STALE_WORKERS_MS = 6 * 60 * 60 * 1000

const worker = new Worker(
  'media',
  async (job, token) => {
    if (!isJobInLanes(allowedJobNames, job.name) && !(await takesOver(job.name))) {
      return await handOffToOtherLane(job, token)
    }
    return await runWithCronLog(job.name, async () => {
      if (job.name === 'transcode-sound') {
        await processTranscodeJob(job)
      } else if (job.name === 'encode-streaming-copy') {
        await processEncodeStreamingCopyJob(job)
      } else if (job.name === 'transcode-backdrop-video') {
        return await processTranscodeBackdropVideoJob(job)
      } else if (job.name === 'transcode-sound-version') {
        await processTranscodeVersionJob(job)
      } else if (job.name === 'render-sound-edit') {
        await processRenderSoundEditJob(job)
      } else if (job.name === 'render-announcement-trim') {
        await processRenderAnnouncementTrimJob(job)
      } else if (job.name === 'open-theme-pull-request') {
        await processOpenThemePullRequestJob(job)
      } else if (job.name === 'separate-stems') {
        await processSeparateStemsJob(job)
      } else if (job.name === 'master-sound') {
        return await processMasterSoundJob(job)
      } else if (job.name === 'backfill-editor-peaks') {
        await processBackfillEditorPeaksJob(job)
      } else if (job.name === 'backfill-release-track-peaks') {
        await processBackfillReleaseTrackPeaksJob(job)
      } else if (job.name === 'media-daily-sweeps') {
        return await runCronTasks({
          'sweep-editor-peaks-backfill': () => processSweepEditorPeaksBackfillJob(job),
          'sweep-expired-stems': () => processSweepExpiredStemsJob(),
          'sweep-mastering-previews': () => processMasteringPreviewRetentionJob(),
          'backdrop-video-cleanup': () => processBackdropVideoCleanup(),
          'backdrop-originals-sweep': () => processBackdropOriginalsSweep(),
          'backdrop-video-backfill': () => processBackdropVideoBackfill(),
        })
      } else if (job.name === 'transcode-release-track') {
        await processTranscodeReleaseTrackJob(job)
      } else if (job.name === 'transcode-release-track-version') {
        await processTranscodeReleaseTrackVersionJob(job)
      } else if (job.name === 'fingerprint-release-track') {
        return await processFingerprintReleaseTrackJob(job)
      } else if (job.name === 'mixcloud-upload') {
        await processMixcloudUploadJob(job)
      } else if (job.name === 'cloud-import-google-drive') {
        await processCloudImportGoogleDriveJob(job)
      } else if (job.name === 'cloud-import-soundcloud') {
        await processSoundcloudImportJob(job)
      } else if (job.name === 'cloud-import-hearthis') {
        await processHearthisImportJob(job)
      } else if (job.name === 'hearthis-embed-localize') {
        await processHearthisEmbedLocalizationJob(job)
      } else if (job.name === 'newsletter-dispatch') {
        await processNewsletterDispatch(job)
      } else if (job.name === 'finalize-broadcast-recording') {
        await processFinalizeBroadcastRecordingJob(job)
      } else if (job.name === 'sound-broadcast') {
        await processSoundBroadcastJob(job)
      } else if (job.name === 'monthly-ledger-rollup') {
        return await processMonthlyLedgerRollup(job)
      } else if (job.name === 'media-minute-tick') {
        return await runCronTasks(
          {
            'channel-watchdog': () => processChannelWatchdogJob(prisma, job),
            'radio-slot-switchover': () => processRadioSlotSwitchoverJob(prisma, job),
            'channel-fallback-reconciler': () => processChannelFallbackReconcilerJob(prisma, job),
          },
          { parallel: true },
        )
      } else if (job.name === 'media-ten-minute-tick') {
        return await runCronTasks(
          {
            'sidecar-cleanup': () => processSidecarCleanupJob(job),
            'sound-fallback-cache-sync': () => processSoundFallbackCacheSyncJob(prisma, job),
            'hls-live-prune': () => processHlsLivePruneJob(job),
            'sweep-stuck-sound-transcodes': () => processSweepStuckSoundTranscodesJob(),
            'rotation-audio-audit': () => processRotationAudioAuditJob(prisma),
          },
          { parallel: true },
        )
      } else if (job.name === 'hls-minio-sync') {
        const summary = await processHlsMinioSyncJob(prisma, job)
        if (summary.uploaded > 0) {
          console.debug('[worker] hls-minio-sync:', JSON.stringify(summary))
        }
        return summary
      } else if (job.name === 'hls-caddy-egress-sync') {
        const summary = await processHlsCaddyEgressSyncJob(job)
        if (summary.lines > 0) {
          console.log('[worker] hls-caddy-egress-sync:', JSON.stringify(summary))
        }
        return summary
      } else if (job.name === 'warm-sound-fallback-cache') {
        const summary = await processWarmSoundFallbackCacheJob(prisma, job)
        if (summary.downloaded > 0) {
          console.log('[worker] warm-sound-fallback-cache:', JSON.stringify(summary))
        }
      } else if (job.name === 'light-minute-tick') {
        return await runCronTasks(
          {
            'broadcast-cap-tick': () => processBroadcastCapTick(prisma),
            'broadcast-reconnect-expiry': () => processBroadcastReconnectExpiry(prisma),
            'post-publish-notify': () => processPostPublishNotifyJob(job),
          },
          { parallel: true },
        )
      } else if (job.name === 'listening-party-announce') {
        const playout = await processListeningPartyPlayoutJob(prisma)
        if (playout.started > 0 || playout.ended > 0) {
          console.log('[worker] listening-party-playout:', JSON.stringify(playout))
        }
        const summary = await processListeningPartyAnnounceJob(prisma)
        if (summary.announced > 0 || summary.failed > 0) {
          console.log('[worker] listening-party-announce:', JSON.stringify(summary))
        }
        return summary
      } else if (job.name === 'listening-party-reminders') {
        const summary = await processListeningPartyRemindersJob(prisma)
        if (summary.told > 0) {
          console.log('[worker] listening-party-reminders:', JSON.stringify(summary))
        }
        return summary
      } else if (job.name === 'weekly-monday') {
        return await runCronTasks({
          'weekly-broadcast-reset': () => processWeeklyBroadcastReset(prisma),
          'tahti-selects-weekly-draw': () => processTahtiSelectsDrawJob(prisma),
        })
      } else if (job.name === 'fan-sub-daily') {
        return await runCronTasks({
          'fan-sub-payout': () => processFanSubPayoutsJob(prisma),
          'fan-sub-expire': () => processFanSubExpire(prisma),
          'fan-subscriber-purge': () => processFanSubscriberPurgeJob(prisma),
        })
      } else if (job.name === 'social-post-dispatch') {
        const { postId } = job.data as { postId: string }
        await processSocialPostDispatchJob(prisma, postId)
      } else if (job.name === 'playable-audio-audit') {
        return await processPlayableAudioAuditJob(prisma)
      } else if (job.name === 'internet-radio-now-playing-sync') {
        return await processInternetRadioNowPlayingSyncJob(job)
      } else if (job.name === 'import-music-news') {
        return await processImportMusicNewsJob(prisma)
      } else if (job.name === 'import-helsinki-music-events') {
        return await runCronTasks({
          'import-city-events': () => processImportHelsinkiMusicEventsJob(prisma),
          'import-facebook-page-events': () => processImportFacebookPageEventsJob(prisma),
          'import-club-events': () => processImportClubEventsJob(prisma),
          'import-ics-events': () => processImportIcsEventsJob(prisma),
          'import-discord-events': () => processImportDiscordEventsJob(prisma),
          'sweep-imported-event-clutter': () => processSweepImportedEventClutterJob(prisma),
        })
      } else if (job.name === 'membership-daily') {
        return await runCronTasks({
          'membership-renewal-reminder': () => processMembershipRenewalJob(job),
          'membership-lapse': () => processMembershipLapseJob(job),
        })
      } else if (job.name === 'mention-digest') {
        return await processMentionDigestJob(job)
      } else if (job.name === 'weekly-recap') {
        const summary = await processWeeklyRecaps(prisma)
        console.log('[worker] weekly-recap:', JSON.stringify(summary))
        return summary
      } else if (job.name === 'listen-session-close') {
        return await processListenSessionCloseJob(job)
      } else if (job.name === 'jam-session-expire') {
        const summary = await expireAbandonedJams(prisma)
        if (summary.ended > 0) console.log('[worker] jam-session-expire:', JSON.stringify(summary))
        return summary
      } else if (job.name === 'revelator-deliver') {
        await processRevelatorDeliverJob(job)
      } else if (job.name === 'hearthis-export') {
        await processHearthisExportJob(job)
      } else if (job.name === 'revelator-royalty-sync') {
        const summary = await processRevelatorRoyaltySyncJob(prisma, job)
        console.log('[worker] revelator-royalty-sync:', JSON.stringify(summary))
        return summary
      } else if (job.name === 'light-daily') {
        return await runCronTasks({
          'tor-exit-list-sync': () => processTorExitListSyncJob(job),
          'download-fraud-scan': () => processDownloadFraudScanJob(job),
          'pattern-fraud-scan': () => processPatternFraudScanJob(job),
          'live-show-recurrence-generate': () => processLiveShowRecurrenceJob(job),
          'embed-cover-backfill': () => processEmbedCoverBackfillJob(),
          'image-renditions-backfill': () => processImageRenditionsBackfillJob(),
          'image-originals-cleanup': () => processImageOriginalsCleanupJob(),
          'cron-run-retention': () => processCronRunRetentionJob(prisma),
          'auth-row-retention': () => processAuthRowRetentionJob(prisma),
          'notification-read-retention': () => processNotificationReadRetentionJob(prisma),
          'chat-removed-retention': () => processChatRemovedRetentionJob(prisma),
          'event-retention': () => processEventRetentionJob(prisma),
        })
      } else if (job.name === 'ai-dj') {
        return await runCronTasks({
          'ai-dj-generate': () => processAiDjGenerateJob(prisma),
          'ai-dj-render': () => processAiDjRenderJob(prisma),
          'ai-dj-queue': () => processAiDjQueueJob(prisma),
        })
      } else if (job.name === 'missed-live-show-scan') {
        const summary = await processMissedLiveShowScanJob(job)
        if (summary.flagged > 0 || summary.autoResolved > 0) {
          console.log('[worker] missed-live-show-scan:', JSON.stringify(summary))
        }
        return summary
      } else if (job.name === 'annual-grant-calc') {
        // Default to the prior calendar year (matches Finnish fiscal year).
        const { year } = job.data as { year?: number }
        const forYear = year ?? new Date().getUTCFullYear() - 1
        const summary = await runAnnualGrantCalc(prisma, forYear)
        console.log(`[worker] annual-grant-calc ${forYear}:`, JSON.stringify(summary))
        return summary
      } else {
        console.log(`[worker] unknown job ${job.name}, skipping`)
      }
    })
  },
  // Explicit and per-container-tunable rather than silently defaulting to
  // BullMQ's factory concurrency of 1 — set WORKER_CONCURRENCY to match each
  // container's actual CPU/memory allocation in infra/docker-stack.yml.
  {
    connection,
    concurrency: parseInt(process.env.WORKER_CONCURRENCY ?? '1', 10),
    // Repeatable (cron) ticks don't carry removeOnComplete/removeOnFail in their
    // stored job options even when registerCrons passes them; this Worker-level
    // fallback is what bounds bull:media:completed/failed for them.
    ...JOB_RETENTION,
  },
)

startFfmpegWatchdog()

worker.on('active', (job) => {
  if (!isJobInLanes(allowedJobNames, job.name)) return
  void recordJobEvent(WORKER_NAME, {
    jobId: String(job.id),
    jobName: job.name,
    status: 'active',
    at: Date.now(),
  })
})

worker.on('completed', (job) => {
  console.log(`[worker] job ${job.id} (${job.name}) completed`)
  void recordJobEvent(WORKER_NAME, {
    jobId: String(job.id),
    jobName: job.name,
    status: 'completed',
    at: Date.now(),
  })
})

worker.on('failed', (job, err) => {
  console.error(`[worker] job ${job?.id} (${job?.name}) failed:`, err)
  if (job) {
    void recordJobEvent(WORKER_NAME, {
      jobId: String(job.id),
      jobName: job.name,
      status: 'failed',
      at: Date.now(),
      errorMessage: err.message,
    })
    void markSoundTranscodeFailed(job, err).catch((markErr: unknown) => {
      console.error(`[worker] could not mark sound for failed job ${job.id} as ERROR:`, markErr)
    })
  }
})

// A stray error anywhere outside the guarded job-processing path above (e.g. a
// timer, or an awaited call whose rejection escapes) would otherwise crash the
// whole process silently, halting every queue until something restarts it.
process.on('unhandledRejection', (reason) => {
  console.error('[worker] unhandledRejection:', reason)
})
process.on('uncaughtException', (err) => {
  console.error('[worker] uncaughtException:', err)
})

registerWorker(WORKER_NAME, WORKER_LANES).catch((err: unknown) => {
  console.error('[worker] failed to register with worker registry:', err)
})
const heartbeatInterval = setInterval(() => {
  void heartbeat(WORKER_NAME)
}, HEARTBEAT_MS)
const pruneStaleWorkersInterval = setInterval(() => {
  void pruneStaleWorkers().catch((err: unknown) => {
    console.error('[worker] failed to prune stale worker-registry entries:', err)
  })
}, PRUNE_STALE_WORKERS_MS)

process.on('SIGTERM', async () => {
  clearInterval(heartbeatInterval)
  clearInterval(pruneStaleWorkersInterval)
  await worker.close()
  await closeSharedRedis()
  await prisma.$disconnect()
  process.exit(0)
})

console.log(`[worker] started as "${WORKER_NAME}", listening for jobs on media queue`)
