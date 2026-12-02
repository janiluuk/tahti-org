// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it, vi } from 'vitest'
import {
  backdropOutputHeight,
  buildBackdropPosterArgs,
  buildBackdropRenditionArgs,
  evaluateBackdropProbe,
  transcodeBackdropVideo,
  type BackdropVideoDeps,
  type FfprobeOutput,
} from './transcode-backdrop-video.js'

const KEY = 'channel-backdrops/artist/abc123.mp4'
const probe1080 = { width: 1920, height: 1080, durationSec: 30 }

function argAfter(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag)
  return i >= 0 ? args[i + 1] : undefined
}

describe('evaluateBackdropProbe', () => {
  const stream = { codec_type: 'video', width: 1920, height: 1080 }

  it('accepts a normal video and reports display dimensions', () => {
    expect(evaluateBackdropProbe({ streams: [stream], format: { duration: '12.5' } })).toEqual({
      ok: true,
      probe: { width: 1920, height: 1080, durationSec: 12.5 },
    })
  })

  it('swaps dimensions for a quarter-turn rotated phone clip', () => {
    const rotated = { ...stream, side_data_list: [{ rotation: -90 }] }
    const verdict = evaluateBackdropProbe({ streams: [rotated], format: { duration: 5 } })
    expect(verdict).toEqual({ ok: true, probe: { width: 1080, height: 1920, durationSec: 5 } })
    const tagged = { ...stream, tags: { rotate: '270' } }
    expect(evaluateBackdropProbe({ streams: [tagged], format: { duration: 5 } })).toMatchObject({
      probe: { width: 1080, height: 1920 },
    })
  })

  it('falls back to the stream duration when the container has none', () => {
    expect(evaluateBackdropProbe({ streams: [{ ...stream, duration: '3.2' }] })).toMatchObject({
      ok: true,
      probe: { durationSec: 3.2 },
    })
  })

  it.each<[string, FfprobeOutput]>([
    ['no video stream', { streams: [{ codec_type: 'audio' }], format: { duration: 3 } }],
    ['missing dimensions', { streams: [{ codec_type: 'video' }], format: { duration: 3 } }],
    [
      'dimensions 9000x1080 too large',
      { streams: [{ ...stream, width: 9000 }], format: { duration: 3 } },
    ],
    ['missing duration', { streams: [stream], format: {} }],
    ['missing duration', { streams: [stream], format: { duration: 'N/A' } }],
  ])('rejects %s', (reason, data) => {
    expect(evaluateBackdropProbe(data)).toEqual({ ok: false, reason })
  })
})

describe('backdropOutputHeight', () => {
  it('caps at the source height and rounds down to even', () => {
    expect(backdropOutputHeight(1080, 720)).toBe(720)
    expect(backdropOutputHeight(1080, 1080)).toBe(1080)
    expect(backdropOutputHeight(2160, 1080)).toBe(1080)
    expect(backdropOutputHeight(481, 720)).toBe(480)
    expect(backdropOutputHeight(480, 1080)).toBe(480)
    expect(backdropOutputHeight(1, 720)).toBe(2)
  })
})

describe('buildBackdropRenditionArgs', () => {
  it('builds a capped, silent, faststart H.264 encode for 720p', () => {
    const args = buildBackdropRenditionArgs({
      inputPath: '/tmp/in',
      outputPath: '/tmp/out.mp4',
      probe: probe1080,
      height: 720,
    })
    expect(args.indexOf('-t')).toBeLessThan(args.indexOf('-i'))
    expect(argAfter(args, '-t')).toBe('120')
    expect(argAfter(args, '-i')).toBe('/tmp/in')
    expect(argAfter(args, '-vf')).toBe('scale=-2:720')
    expect(argAfter(args, '-fpsmax')).toBe('30')
    expect(argAfter(args, '-c:v')).toBe('libx264')
    expect(argAfter(args, '-crf')).toBe('26')
    expect(argAfter(args, '-maxrate')).toBe('2500k')
    expect(argAfter(args, '-bufsize')).toBe('5000k')
    expect(argAfter(args, '-profile:v')).toBe('high')
    expect(argAfter(args, '-level:v')).toBe('4.1')
    expect(argAfter(args, '-pix_fmt')).toBe('yuv420p')
    expect(argAfter(args, '-movflags')).toBe('+faststart')
    expect(argAfter(args, '-map_metadata')).toBe('-1')
    expect(args).toContain('-an')
    expect(args.at(-1)).toBe('/tmp/out.mp4')
  })

  it('uses the higher maxrate for 1080p and never upscales a small source', () => {
    const args = buildBackdropRenditionArgs({
      inputPath: '/tmp/in',
      outputPath: '/tmp/out.mp4',
      probe: { width: 854, height: 480, durationSec: 10 },
      height: 1080,
    })
    expect(argAfter(args, '-maxrate')).toBe('5000k')
    expect(argAfter(args, '-vf')).toBe('scale=-2:480')
  })
})

describe('buildBackdropPosterArgs', () => {
  it('grabs one frame half a second in, at most 720 tall', () => {
    const args = buildBackdropPosterArgs({
      inputPath: '/tmp/in',
      outputPath: '/tmp/p.jpg',
      probe: probe1080,
    })
    expect(args.indexOf('-ss')).toBeLessThan(args.indexOf('-i'))
    expect(argAfter(args, '-ss')).toBe('0.5')
    expect(argAfter(args, '-frames:v')).toBe('1')
    expect(argAfter(args, '-vf')).toBe('scale=-2:720')
    expect(args.at(-1)).toBe('/tmp/p.jpg')
  })

  it('uses the first frame of a very short clip', () => {
    const args = buildBackdropPosterArgs({
      inputPath: '/tmp/in',
      outputPath: '/tmp/p.jpg',
      probe: { width: 640, height: 360, durationSec: 0.6 },
    })
    expect(argAfter(args, '-ss')).toBe('0')
    expect(argAfter(args, '-vf')).toBe('scale=-2:360')
  })
})

function fakeDeps(overrides: Partial<BackdropVideoDeps> = {}): BackdropVideoDeps {
  return {
    objectByteSize: vi.fn().mockResolvedValue(1024),
    downloadToFile: vi.fn().mockResolvedValue(undefined),
    uploadFile: vi.fn().mockResolvedValue(undefined),
    probe: vi.fn().mockResolvedValue({
      streams: [{ codec_type: 'video', width: 1920, height: 1080 }],
      format: { duration: '8' },
    }),
    ffmpeg: vi.fn().mockResolvedValue(undefined),
    makeTmpDir: vi.fn().mockResolvedValue('/tmp/backdrop-test'),
    removeTmpDir: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }
}

describe('transcodeBackdropVideo', () => {
  it('writes both renditions and the poster, uploading the 720p marker last', async () => {
    const deps = fakeDeps()
    const result = await transcodeBackdropVideo(KEY, deps)
    expect(result.status).toBe('done')
    expect(deps.ffmpeg).toHaveBeenCalledTimes(3)
    const uploads = vi.mocked(deps.uploadFile).mock.calls.map(([key, , type]) => [key, type])
    expect(uploads).toEqual([
      [`${KEY}.h1080.mp4`, 'video/mp4'],
      [`${KEY}.poster.jpg`, 'image/jpeg'],
      [`${KEY}.h720.mp4`, 'video/mp4'],
    ])
    expect(deps.removeTmpDir).toHaveBeenCalledWith('/tmp/backdrop-test')
  })

  it('also makes copies of collection and sound background videos', async () => {
    for (const key of ['collections/artist/loop.mp4', 'sound/artist/s1/bg.webm']) {
      const deps = fakeDeps()
      expect(await transcodeBackdropVideo(key, deps)).toMatchObject({ status: 'done' })
      expect(deps.uploadFile).toHaveBeenCalledWith(
        `${key}.h720.mp4`,
        expect.any(String),
        'video/mp4',
      )
    }
  })

  it('finishes without encoding when the probe rejects the source', async () => {
    const deps = fakeDeps({ probe: vi.fn().mockResolvedValue({ streams: [] }) })
    expect(await transcodeBackdropVideo(KEY, deps)).toEqual({
      status: 'skipped',
      reason: 'no video stream',
    })
    expect(deps.ffmpeg).not.toHaveBeenCalled()
    expect(deps.uploadFile).not.toHaveBeenCalled()
    expect(deps.removeTmpDir).toHaveBeenCalled()
  })

  it('finishes without encoding when ffprobe cannot read the file', async () => {
    const deps = fakeDeps({ probe: vi.fn().mockRejectedValue(new Error('invalid data')) })
    expect(await transcodeBackdropVideo(KEY, deps)).toEqual({
      status: 'skipped',
      reason: 'unreadable media',
    })
  })

  it('skips missing sources, non-originals and renditions without downloading', async () => {
    const deps = fakeDeps({ objectByteSize: vi.fn().mockResolvedValue(null) })
    expect(await transcodeBackdropVideo(KEY, deps)).toMatchObject({ reason: 'source missing' })
    for (const key of [`${KEY}.h720.mp4`, 'channel-backdrops/artist/x.png', 'raw/a/x.mp4']) {
      expect(await transcodeBackdropVideo(key, deps)).toMatchObject({ status: 'skipped' })
    }
    expect(deps.downloadToFile).not.toHaveBeenCalled()
  })

  it('throws (so BullMQ retries) when ffmpeg fails, and still cleans up', async () => {
    const deps = fakeDeps({ ffmpeg: vi.fn().mockRejectedValue(new Error('encoder crashed')) })
    await expect(transcodeBackdropVideo(KEY, deps)).rejects.toThrow('encoder crashed')
    expect(deps.uploadFile).not.toHaveBeenCalled()
    expect(deps.removeTmpDir).toHaveBeenCalled()
  })
})
