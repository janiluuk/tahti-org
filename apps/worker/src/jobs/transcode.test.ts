// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Job } from 'bullmq'

const { prismaMock, downloadSourceCached, ffprobe, mkdtemp, rm, notifyJobOutcome } = vi.hoisted(
  () => ({
    notifyJobOutcome: vi.fn(),
    prismaMock: {
      sound: { findUnique: vi.fn(), update: vi.fn() },
      soundVersion: { count: vi.fn() },
    },
    downloadSourceCached: vi.fn(),
    ffprobe: vi.fn(),
    mkdtemp: vi.fn(),
    rm: vi.fn(),
  }),
)

vi.mock('node:fs/promises', () => ({ mkdtemp, rm }))
vi.mock('fluent-ffmpeg', () => ({ default: Object.assign(vi.fn(), { ffprobe }) }))
vi.mock('@tahti/db', () => ({
  prisma: prismaMock,
  ensureInitialVersion: vi.fn(),
  notifyJobOutcome,
  Prisma: { DbNull: 'DbNull' },
}))
vi.mock('../lib/source-cache.js', () => ({ downloadSourceCached }))
vi.mock('../lib/minio.js', () => ({ uploadFile: vi.fn() }))
vi.mock('../lib/queue.js', () => ({
  enqueueEncodeStreamingCopy: vi.fn(),
  enqueueRightsScan: vi.fn(),
  enqueueWarmSoundFallbackCache: vi.fn(),
}))
vi.mock('../lib/new-track-announcement.js', () => ({
  announceNewPublicTrack: vi.fn(),
  isFirstTranscode: vi.fn().mockResolvedValue(false),
}))
vi.mock('../lib/audio-analysis.js', () => ({
  analyzeAudioAcoustics: vi.fn(),
  prepareAnalysisWav: vi.fn(),
}))
vi.mock('../lib/waveform.js', () => ({ extractWaveformPeaks: vi.fn() }))
vi.mock('../lib/editor-peaks.js', () => ({
  extractAndStoreFinePeaks: vi.fn(),
  extractEditorPeaksPyramid: vi.fn(),
  finePeaksKey: vi.fn(),
}))

import { extractWaveformPeaks } from '../lib/waveform.js'
import { rowPeaksOrRetry } from '../lib/row-peaks.js'
import { freshPeaksData, isKilledFfmpeg, processTranscodeJob } from './transcode.js'

function jobFor(attemptsMade: number, attempts = 3): Job {
  return { data: { itemId: 'snd-1' }, attemptsMade, opts: { attempts } } as unknown as Job
}

function lastUpdateData(): Record<string, unknown> {
  const calls = prismaMock.sound.update.mock.calls
  return calls[calls.length - 1]![0].data
}

describe('processTranscodeJob failures', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mkdtemp.mockResolvedValue('/tmp/tahti-transcode-xyz')
    rm.mockResolvedValue(undefined)
    prismaMock.sound.findUnique.mockResolvedValue({
      id: 'snd-1',
      rawKey: 'uploads/secret-key',
      status: 'PENDING',
      title: 'Night drive',
      channelId: 'ch-1',
      channel: { slug: 'dj', userId: 'user-1' },
    })
    prismaMock.sound.update.mockResolvedValue({})
    downloadSourceCached.mockResolvedValue(undefined)
  })

  it('clears an earlier failure reason when processing starts', async () => {
    downloadSourceCached.mockRejectedValue(new Error('NoSuchKey'))
    await expect(processTranscodeJob(jobFor(2))).rejects.toThrow('NoSuchKey')
    expect(prismaMock.sound.update.mock.calls[0]![0].data).toEqual({
      status: 'PROCESSING',
      processingError: null,
    })
  })

  it('stores a plain reason on the final attempt when the file is unreadable', async () => {
    ffprobe.mockImplementation((_path: string, cb: (err: Error) => void) =>
      cb(new Error('/tmp/tahti-transcode-xyz/raw_input: Invalid data found')),
    )
    await expect(processTranscodeJob(jobFor(2))).rejects.toThrow()
    const data = lastUpdateData()
    expect(data.status).toBe('ERROR')
    expect(data.processingError).toBe('The file is not a supported audio format, or it is damaged.')
    expect(String(data.processingError)).not.toContain('/tmp')
  })

  it('reports a missing source on the final attempt', async () => {
    downloadSourceCached.mockRejectedValue(new Error('NoSuchKey: uploads/secret-key'))
    await expect(processTranscodeJob(jobFor(0, 1))).rejects.toThrow()
    const data = lastUpdateData()
    expect(data.status).toBe('ERROR')
    expect(data.processingError).toBe(
      'The uploaded file could not be found. Try uploading it again.',
    )
  })

  it('tells the artist on the final attempt only', async () => {
    downloadSourceCached.mockRejectedValue(new Error('NoSuchKey'))
    await expect(processTranscodeJob(jobFor(0))).rejects.toThrow()
    expect(notifyJobOutcome).not.toHaveBeenCalled()
    await expect(processTranscodeJob(jobFor(2))).rejects.toThrow()
    expect(notifyJobOutcome).toHaveBeenCalledWith(
      prismaMock,
      expect.objectContaining({
        userId: 'user-1',
        outcome: 'failed',
        title: '"Night drive" could not be processed',
        body: 'The uploaded file could not be found. Try uploading it again.',
        url: '/studio/sounds/snd-1',
      }),
    )
  })

  it('keeps the sound pending while BullMQ still has attempts left', async () => {
    downloadSourceCached.mockRejectedValue(new Error('timeout'))
    await expect(processTranscodeJob(jobFor(0))).rejects.toThrow('timeout')
    expect(lastUpdateData()).toEqual({ status: 'PENDING' })
  })
})

describe('uploadReadyNotice', () => {
  it('says whether the new track is live or private', async () => {
    const { uploadReadyNotice } = await import('./transcode.js')
    const base = { id: 's1', title: 'Night drive', channel: { userId: 'u1' } }
    expect(uploadReadyNotice({ ...base, isPublic: true })).toMatchObject({
      userId: 'u1',
      outcome: 'done',
      title: '"Night drive" is ready',
      body: 'It is live on your channel.',
      url: '/studio/sounds/s1',
    })
    expect(uploadReadyNotice({ ...base, isPublic: false }).body).toBe(
      'It is saved as private; publish it from Studio when you are ready.',
    )
  })
})

describe('processTranscodeJob hangs', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    prismaMock.sound.findUnique.mockResolvedValue({
      id: 'snd-1',
      title: 'Track',
      rawKey: 'raw/snd-1',
      status: 'PENDING',
      isPublic: true,
      channelId: 'ch-1',
      channel: { slug: 'artist', userId: 'user-1' },
    })
    prismaMock.sound.update.mockResolvedValue({})
    mkdtemp.mockResolvedValue('/tmp/tahti-transcode-x')
    rm.mockResolvedValue(undefined)
    downloadSourceCached.mockResolvedValue(undefined)
  })

  it('fails at once without a retry when the watchdog killed ffprobe', async () => {
    ffprobe.mockImplementation((_path: string, cb: (err: Error) => void) =>
      cb(new Error('ffprobe exited with code null')),
    )

    await expect(processTranscodeJob(jobFor(0))).rejects.toMatchObject({
      name: 'UnrecoverableError',
    })
    expect(lastUpdateData()).toMatchObject({ status: 'ERROR' })
    expect(notifyJobOutcome).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ outcome: 'failed' }),
    )
  })

  it('times out a hung download and keeps the attempts BullMQ has left', async () => {
    vi.useFakeTimers()
    try {
      downloadSourceCached.mockReturnValue(new Promise(() => {}))
      const result = processTranscodeJob(jobFor(0))
      const assertion = expect(result).rejects.toThrow('download timed out')
      await vi.advanceTimersByTimeAsync(15 * 60 * 1000)
      await assertion
      expect(lastUpdateData()).toEqual({ status: 'PENDING' })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('isKilledFfmpeg', () => {
  it('recognises a signal-killed ffmpeg or ffprobe', () => {
    expect(isKilledFfmpeg(new Error('ffmpeg was killed with signal SIGKILL'))).toBe(true)
    expect(isKilledFfmpeg(new Error('ffprobe exited with code null'))).toBe(true)
    expect(isKilledFfmpeg(new Error('ffmpeg exited with code 1: Invalid data'))).toBe(false)
  })
})

describe('freshPeaksData', () => {
  it('clears both peaks columns when extraction fails on new audio', () => {
    expect(freshPeaksData(null, null)).toEqual({
      peaks: 'DbNull',
      editorPeaks: 'DbNull',
      editorPeaksFailures: 0,
    })
  })

  it('stores the extracted peaks', () => {
    const pyramid = { coarse: [1] } as unknown as Parameters<typeof freshPeaksData>[1]
    expect(freshPeaksData([4, 5], pyramid)).toEqual({
      peaks: [4, 5],
      editorPeaks: pyramid,
      editorPeaksFailures: 0,
    })
  })
})

describe('rowPeaksOrRetry', () => {
  beforeEach(() => {
    vi.mocked(extractWaveformPeaks).mockReset()
  })

  it('keeps peaks read from the upload', async () => {
    expect(await rowPeaksOrRetry([0.1, 0.5], '/tmp/out.mp3')).toEqual([0.1, 0.5])
    expect(extractWaveformPeaks).not.toHaveBeenCalled()
  })

  it('reads the waveform from the encoded copy when the upload gave none', async () => {
    vi.mocked(extractWaveformPeaks).mockResolvedValue([0.2, 0.4])
    expect(await rowPeaksOrRetry(null, '/tmp/out.flac')).toEqual([0.2, 0.4])
    expect(await rowPeaksOrRetry([], '/tmp/out.flac')).toEqual([0.2, 0.4])
    expect(extractWaveformPeaks).toHaveBeenCalledWith('/tmp/out.flac')
  })

  it('leaves null for the backfill when both reads fail', async () => {
    vi.mocked(extractWaveformPeaks).mockResolvedValue(null)
    expect(await rowPeaksOrRetry(null, '/tmp/out.mp3')).toBeNull()
  })
})

describe('rightsGate', () => {
  it('holds a new track for the copyright check', async () => {
    const { rightsGate } = await import('./transcode.js')
    expect(
      rightsGate({ contentType: 'TRACK', rightsState: 'UNCHECKED' }, 240, true, false),
    ).toEqual({
      gated: true,
      scan: true,
      rightsState: 'CHECKING',
    })
  })

  it('scans a real set but releases it at once', async () => {
    const { rightsGate } = await import('./transcode.js')
    expect(
      rightsGate({ contentType: 'DJ_SET', rightsState: 'UNCHECKED' }, 3600, true, false),
    ).toEqual({
      gated: false,
      scan: true,
    })
  })

  it('keeps a held track held through a re-transcode and leaves old tracks alone', async () => {
    const { rightsGate } = await import('./transcode.js')
    expect(rightsGate({ contentType: 'TRACK', rightsState: 'HELD' }, 240, false, true)).toEqual({
      gated: true,
      scan: false,
    })
    expect(
      rightsGate({ contentType: 'TRACK', rightsState: 'UNCHECKED' }, 240, false, false),
    ).toEqual({
      gated: false,
      scan: false,
    })
  })
})
