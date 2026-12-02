// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Job } from 'bullmq'

const { prismaMock, download, pyramid, rowPeaks } = vi.hoisted(() => ({
  prismaMock: { sound: { findUnique: vi.fn(), update: vi.fn() } },
  download: vi.fn(),
  pyramid: vi.fn(),
  rowPeaks: vi.fn(),
}))

vi.mock('@tahti/db', () => ({ prisma: prismaMock, Prisma: { DbNull: 'DbNull' } }))
vi.mock('../lib/source-cache.js', () => ({ downloadSourceCached: download }))
vi.mock('../lib/editor-peaks.js', () => ({
  extractEditorPeaksPyramid: pyramid,
  extractAndStoreFinePeaks: vi.fn(),
  finePeaksKey: vi.fn(),
}))
vi.mock('../lib/waveform.js', () => ({ extractWaveformPeaks: rowPeaks }))
vi.mock('@tahti/audio-edit', () => ({ needsFinePeaks: () => false }))

import { processBackfillEditorPeaksJob } from './backfill-editor-peaks.js'

const job = { data: { itemId: 's1' } } as Job

describe('processBackfillEditorPeaksJob', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    download.mockResolvedValue(undefined)
  })

  it('fills the track-row waveform for a sound that has editor peaks but no row peaks, from its MP3', async () => {
    prismaMock.sound.findUnique.mockResolvedValue({
      id: 's1',
      status: 'READY',
      durationSec: 233,
      editorPeaks: { coarse: [] },
      peaks: null,
      rawKey: null,
      flacKey: null,
      mp3Key: 'mp3/s1.mp3',
      sourceChannels: 2,
      channel: { slug: 'minh' },
    })
    rowPeaks.mockResolvedValue([10, 200, 90])
    await processBackfillEditorPeaksJob(job)
    expect(download).toHaveBeenCalledWith('mp3/s1.mp3', expect.any(String))
    expect(pyramid).not.toHaveBeenCalled()
    expect(prismaMock.sound.update).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: expect.objectContaining({ peaks: [10, 200, 90] }),
    })
  })

  it('stores an empty waveform when the audio yields none, so the sweep stops retrying it', async () => {
    prismaMock.sound.findUnique.mockResolvedValue({
      id: 's1',
      status: 'READY',
      durationSec: 233,
      editorPeaks: { coarse: [] },
      peaks: null,
      rawKey: null,
      flacKey: null,
      mp3Key: 'mp3/s1.mp3',
      sourceChannels: 2,
      channel: { slug: 'minh' },
    })
    rowPeaks.mockResolvedValue(null)
    await processBackfillEditorPeaksJob(job)
    expect(prismaMock.sound.update).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: expect.objectContaining({ peaks: [] }),
    })
  })

  it('does nothing when both kinds of peaks are already there', async () => {
    prismaMock.sound.findUnique.mockResolvedValue({
      id: 's1',
      status: 'READY',
      durationSec: 60,
      editorPeaks: { coarse: [] },
      peaks: [1, 2, 3],
      rawKey: 'raw/s1',
      flacKey: null,
      mp3Key: null,
      sourceChannels: 2,
      channel: { slug: 'minh' },
    })
    await processBackfillEditorPeaksJob(job)
    expect(download).not.toHaveBeenCalled()
    expect(prismaMock.sound.update).not.toHaveBeenCalled()
  })
  const missingEditorPeaks = {
    id: 's1',
    status: 'READY',
    durationSec: 120,
    editorPeaks: null,
    peaks: [1, 2],
    rawKey: 'raw/s1',
    flacKey: null,
    mp3Key: null,
    sourceChannels: 2,
    channel: { slug: 'minh' },
  }

  it('counts a run that could not compute editor peaks', async () => {
    prismaMock.sound.findUnique.mockResolvedValue(missingEditorPeaks)
    pyramid.mockResolvedValue(null)
    await processBackfillEditorPeaksJob(job)
    expect(prismaMock.sound.update).toHaveBeenCalledTimes(1)
    expect(prismaMock.sound.update).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: { editorPeaksFailures: { increment: 1 } },
    })
  })

  it('counts a run that throws only after its last retry', async () => {
    prismaMock.sound.findUnique.mockResolvedValue(missingEditorPeaks)
    prismaMock.sound.update.mockResolvedValue({})
    download.mockRejectedValue(new Error('NoSuchKey'))
    const attempt = (attemptsMade: number) =>
      ({ data: { itemId: 's1' }, attemptsMade, opts: { attempts: 3 } }) as unknown as Job

    await expect(processBackfillEditorPeaksJob(attempt(0))).rejects.toThrow('NoSuchKey')
    expect(prismaMock.sound.update).not.toHaveBeenCalled()

    await expect(processBackfillEditorPeaksJob(attempt(2))).rejects.toThrow('NoSuchKey')
    expect(prismaMock.sound.update).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: { editorPeaksFailures: { increment: 1 } },
    })
  })
})
