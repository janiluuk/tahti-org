// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { mediaQueue } from './queue.js'

export const EVENT_IMPORT_JOB = 'import-helsinki-music-events'
const MANUAL_BUCKET_MS = 10 * 60 * 1000

/** Queues the daily city event import now. Clicks within the same ten
 * minutes share one job id, so a double click runs it once. */
export async function enqueueEventImportNow(now = new Date()): Promise<string> {
  const bucket = Math.floor(now.getTime() / MANUAL_BUCKET_MS)
  const jobId = `${EVENT_IMPORT_JOB}-manual-${bucket}`
  await mediaQueue.add(EVENT_IMPORT_JOB, {}, { jobId })
  return jobId
}
