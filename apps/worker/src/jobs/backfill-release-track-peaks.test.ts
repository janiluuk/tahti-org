// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Job } from 'bullmq'

const { prismaMock, download, rowPeaks } = vi.hoisted(() => ({
  prismaMock: { releaseTrack: { findUnique: vi.fn(), update: vi.fn() } },
  download: vi.fn(),
  rowPeaks: vi.fn(),
}))

vi.mock('@tahti/db', () => ({ prisma: prismaMock, Prisma: { DbNull: 'DbNull' } }))
vi.mock('../lib/source-cache.js', () => ({ downloadSourceCached: download }))
vi.mock('../lib/waveform.js', () => ({ extractWaveformPeaks: rowPeaks }))

import { processBackfillReleaseTrackPeaksJob } from './backfill-release-track-peaks.js'

const job = { data: { trackId: 'rt1' } } as Job

describe('processBackfillReleaseTrackPeaksJob', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    download.mockResolvedValue(undefined)
  })

  it('fills ReleaseTrack.peaks from flac when missing', async () => {
    prismaMock.releaseTrack.findUnique.mockResolvedValue({
      id: 'rt1',
      status: 'READY',
      peaks: null,
      sourceKey: null,
      streamKey: null,
      flacKey: 'flac/rt1.flac',
    })
    rowPeaks.mockResolvedValue([10, 200, 90])
    await processBackfillReleaseTrackPeaksJob(job)
    expect(download).toHaveBeenCalledWith('flac/rt1.flac', expect.any(String))
    expect(prismaMock.releaseTrack.update).toHaveBeenCalledWith({
      where: { id: 'rt1' },
      data: { peaks: [10, 200, 90] },
    })
  })

  it('no-ops when peaks already exist', async () => {
    prismaMock.releaseTrack.findUnique.mockResolvedValue({
      id: 'rt1',
      status: 'READY',
      peaks: [1, 2, 3],
      sourceKey: 'src',
      streamKey: null,
      flacKey: null,
    })
    await processBackfillReleaseTrackPeaksJob(job)
    expect(download).not.toHaveBeenCalled()
    expect(prismaMock.releaseTrack.update).not.toHaveBeenCalled()
  })
})
