// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { Job } from 'bullmq'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prisma, Prisma } from '@tahti/db'
import { downloadSourceCached } from '../lib/source-cache.js'
import { extractWaveformPeaks } from '../lib/waveform.js'

export const BACKFILL_RELEASE_TRACK_PEAKS_JOB = 'backfill-release-track-peaks'

/** Fill ReleaseTrack.peaks for READY tracks that have audio but no waveform. */
export async function processBackfillReleaseTrackPeaksJob(job: Job): Promise<void> {
  const { trackId } = job.data as { trackId: string }

  const track = await prisma.releaseTrack.findUnique({
    where: { id: trackId },
    select: {
      id: true,
      status: true,
      peaks: true,
      sourceKey: true,
      streamKey: true,
      flacKey: true,
    },
  })

  if (!track || track.status !== 'READY') return
  if (track.peaks !== null) return

  const sourceKey = track.flacKey ?? track.sourceKey ?? track.streamKey
  if (!sourceKey) return

  const tmpDir = await mkdtemp(join(tmpdir(), 'tahti-rt-peaks-'))
  try {
    const rawPath = join(tmpDir, 'source')
    await downloadSourceCached(sourceKey, rawPath)
    const peaks = (await extractWaveformPeaks(rawPath)) ?? []
    await prisma.releaseTrack.update({
      where: { id: trackId },
      data: { peaks: peaks as unknown as Prisma.InputJsonValue },
    })
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
}
