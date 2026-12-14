// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { prisma } from '@tahti/db'
import { enqueueRightsScan } from '../lib/queue.js'

/** A track waits this long in CHECKING before the sweep scans it again. */
export const RIGHTS_RESCAN_AFTER_MS = 20 * 60 * 1000
/** After this many failed scans the track waits for the board instead. */
export const RIGHTS_MAX_FAILED_SCANS = 6
const BATCH = 20

/**
 * Tracks held for the copyright check whose scan failed (lookup down) or
 * never ran are scanned again, so an outage delays a release instead of
 * skipping the check. Runs on the ten-minute tick.
 */
export async function processSweepRightsChecksJob(): Promise<{ rescanned: number }> {
  const cutoff = new Date(Date.now() - RIGHTS_RESCAN_AFTER_MS)
  const waiting = await prisma.sound.findMany({
    where: { rightsState: 'CHECKING', updatedAt: { lt: cutoff }, rawKey: { not: null } },
    select: {
      id: true,
      rightsChecks: { select: { outcome: true, createdAt: true }, orderBy: { createdAt: 'desc' } },
    },
    orderBy: { updatedAt: 'asc' },
    take: BATCH,
  })
  let rescanned = 0
  for (const sound of waiting) {
    const failed = sound.rightsChecks.filter((check) => check.outcome === 'ERROR').length
    const latest = sound.rightsChecks[0]
    if (failed >= RIGHTS_MAX_FAILED_SCANS) continue
    if (latest && latest.outcome !== 'ERROR') continue
    if (latest && latest.createdAt > cutoff) continue
    await enqueueRightsScan('SOUND', sound.id)
    rescanned += 1
  }
  return { rescanned }
}
