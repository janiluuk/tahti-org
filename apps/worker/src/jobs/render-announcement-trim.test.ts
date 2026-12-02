// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { copyFile, mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Job } from 'bullmq'

const db = vi.hoisted(() => ({ updateMany: vi.fn() }))
const minio = vi.hoisted(() => ({ downloadToFile: vi.fn(), uploadFile: vi.fn() }))
vi.mock('@tahti/db', () => ({ prisma: { announcementClip: db } }))
vi.mock('../lib/minio.js', () => minio)
import {
  broadcastSampleRate,
  processRenderAnnouncementTrimJob,
  renderAnnouncementAudio,
} from './render-announcement-trim.js'
const run = promisify(execFile)
let dir: string
const settings = {
  clipId: 'clip',
  sourceKey: 'source',
  outputKeyPrefix: 'announcements/own/a',
  startSec: 0.25,
  endSec: 1.75,
  fadeInSec: 0.02,
  fadeOutSec: 0.02,
  normalize: true,
  removeRumble: true,
  compress: true,
  deEss: true,
  warmth: true,
  clarity: true,
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'clip-render-test-'))
  await run('ffmpeg', [
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=2',
    '-c:a',
    'pcm_s24le',
    join(dir, 'original.wav'),
  ])
})
afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})
async function probe(path: string) {
  const { stdout } = await run('ffprobe', [
    '-v',
    'quiet',
    '-show_streams',
    '-show_format',
    '-of',
    'json',
    path,
  ])
  return JSON.parse(stdout)
}

describe('lossless clip renders', () => {
  it('renders the vocal chain to a 24-bit FLAC master at the source rate and a separate MP3, leaving original bytes unchanged', async () => {
    const before = await readFile(join(dir, 'original.wav'))
    await renderAnnouncementAudio(
      join(dir, 'original.wav'),
      join(dir, 'master.flac'),
      join(dir, 'broadcast.mp3'),
      settings,
    )
    const master = await probe(join(dir, 'master.flac'))
    expect(master.streams[0]).toMatchObject({
      codec_name: 'flac',
      sample_rate: '48000',
      bits_per_raw_sample: '24',
    })
    expect(Number(master.format.duration)).toBeCloseTo(1.5, 2)
    const broadcast = await probe(join(dir, 'broadcast.mp3'))
    expect(broadcast.streams[0]).toMatchObject({ codec_name: 'mp3', sample_rate: '48000' })
    expect(Number(broadcast.format.duration)).toBeCloseTo(1.5, 1)
    expect(await readFile(join(dir, 'original.wav'))).toEqual(before)
  })
  it('keeps a high source rate in the master and resamples only the MP3', async () => {
    await run('ffmpeg', [
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=96000:duration=1',
      '-c:a',
      'pcm_s24le',
      join(dir, 'hires.wav'),
    ])
    await renderAnnouncementAudio(
      join(dir, 'hires.wav'),
      join(dir, 'hires.flac'),
      join(dir, 'hires.mp3'),
      { ...settings, startSec: 0, endSec: 1 },
    )
    expect((await probe(join(dir, 'hires.flac'))).streams[0].sample_rate).toBe('96000')
    expect((await probe(join(dir, 'hires.mp3'))).streams[0].sample_rate).toBe('48000')
    expect(broadcastSampleRate(44100)).toBe(44100)
    expect(broadcastSampleRate(88200)).toBe(48000)
  })
  it('rejects trimming outside the real source duration', async () => {
    await expect(
      renderAnnouncementAudio(
        join(dir, 'original.wav'),
        join(dir, 'bad.flac'),
        join(dir, 'bad.mp3'),
        { ...settings, endSec: 20 },
      ),
    ).rejects.toThrow('outside')
  })
  it('stores the master and the broadcast derivative under separate keys', async () => {
    db.updateMany.mockResolvedValue({ count: 1 })
    minio.downloadToFile.mockImplementation(async (_key: string, path: string) => {
      await copyFile(join(dir, 'original.wav'), path)
    })
    await processRenderAnnouncementTrimJob({
      data: { ...settings, editorToken: 'token' },
    } as Job)
    const uploads = minio.uploadFile.mock.calls.map(([key, , type]) => [key, type])
    expect(uploads).toEqual([
      [expect.stringMatching(/^announcements\/own\/a\/.+\.flac$/), 'audio/flac'],
      [expect.stringMatching(/^announcements\/own\/a\/.+\.mp3$/), 'audio/mpeg'],
    ])
    expect(db.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'clip', renderToken: 'token' },
      data: {
        draftAudioKey: uploads[1]![0],
        draftMasterAudioKey: uploads[0]![0],
        draftDurationSec: 2,
        draftStatus: 'READY',
      },
    })
  })
  it('ignores superseded or deleted preview jobs', async () => {
    db.updateMany.mockReset()
    db.updateMany.mockResolvedValue({ count: 0 })
    await processRenderAnnouncementTrimJob({
      data: { ...settings, editorToken: 'old-token' },
    } as Job)
    expect(db.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'clip', renderToken: 'old-token' } }),
    )
    expect(db.updateMany).toHaveBeenCalledTimes(1)
  })
})
