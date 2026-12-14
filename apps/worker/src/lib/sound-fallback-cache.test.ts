// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdir, rm, writeFile, stat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const { downloadToFile, objectByteSize, quarantineUnplayableSound } = vi.hoisted(() => ({
  downloadToFile: vi.fn(),
  objectByteSize: vi.fn(),
  quarantineUnplayableSound: vi.fn(async () => 'quarantined'),
}))

vi.mock('./minio.js', () => ({ downloadToFile, objectByteSize }))
vi.mock('@tahti/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tahti/db')>()
  return { ...actual, quarantineUnplayableSound }
})

import { syncChannelSoundFallbackCache } from './sound-fallback-cache.js'

const prismaMock = {
  channel: { findUnique: vi.fn() },
  sound: { findMany: vi.fn() },
  curatedRotationItem: { findMany: vi.fn() },
  announcementSettings: { findUnique: vi.fn() },
  announcementClip: { findMany: vi.fn() },
  broadcast: { findFirst: vi.fn() },
  listeningParty: { findMany: vi.fn(async () => []) },
}

describe('syncChannelSoundFallbackCache', () => {
  const root = join(tmpdir(), `tahti-afc-${Date.now()}`)
  const channelId = 'ch-cache'

  beforeEach(async () => {
    vi.clearAllMocks()
    await mkdir(root, { recursive: true })
    prismaMock.channel.findUnique.mockResolvedValue({
      slug: 'some-artist',
      fallbackMode: 'shuffle',
      fallbackEnabled: true,
      announcementsEnabled: true,
    })
    prismaMock.announcementSettings.findUnique.mockResolvedValue(null)
    prismaMock.announcementClip.findMany.mockResolvedValue([])
    prismaMock.curatedRotationItem.findMany.mockResolvedValue([])
    prismaMock.broadcast.findFirst.mockResolvedValue(null)
    prismaMock.sound.findMany.mockResolvedValue([
      {
        id: 'item-1',
        title: 'Live set',
        mp3Key: 'mp3/artist/item-1.mp3',
        flacKey: null,
        durationSec: 120,
        isFallback: true,
        fallbackOrder: null,
        lastFallbackPlayedAt: null,
      },
    ])
    objectByteSize.mockResolvedValue(1000)
    downloadToFile.mockImplementation(async (_key: string, dest: string) => {
      await writeFile(dest, 'x'.repeat(1000))
    })
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('downloads pool files and writes local fallback.m3u', async () => {
    const summary = await syncChannelSoundFallbackCache(prismaMock as never, channelId, root, 24)

    expect(summary.downloaded).toBe(1)
    const m3u = await stat(join(root, channelId, 'fallback.m3u'))
    expect(m3u.isFile()).toBe(true)
    expect(downloadToFile).toHaveBeenCalledWith(
      'mp3/artist/item-1.mp3',
      join(root, channelId, 'mp3__artist__item-1.mp3'),
    )
  })

  it('skips download when local file matches remote size', async () => {
    const dest = join(root, channelId, 'mp3__artist__item-1.mp3')
    await mkdir(join(root, channelId), { recursive: true })
    await writeFile(dest, 'x'.repeat(1000))

    const summary = await syncChannelSoundFallbackCache(prismaMock as never, channelId, root, 24)

    expect(summary.skipped).toBe(1)
    expect(summary.downloaded).toBe(0)
    expect(downloadToFile).not.toHaveBeenCalled()
  })

  it('prunes cached files removed from the rotation pool', async () => {
    const channelDir = join(root, channelId)
    await mkdir(channelDir, { recursive: true })
    await writeFile(join(channelDir, 'stale.mp3'), 'old')
    await writeFile(join(channelDir, 'fallback.m3u'), '#EXTM3U\n')

    const summary = await syncChannelSoundFallbackCache(prismaMock as never, channelId, root, 24)

    expect(summary.pruned).toBe(1)
    await expect(stat(join(channelDir, 'stale.mp3'))).rejects.toThrow()
  })

  it('respects maxItems when building the cache pool', async () => {
    prismaMock.sound.findMany.mockResolvedValue([
      {
        id: 'item-1',
        title: 'First',
        mp3Key: 'mp3/a1.mp3',
        flacKey: null,
        durationSec: 60,
        isFallback: true,
        fallbackOrder: 0,
        lastFallbackPlayedAt: null,
      },
      {
        id: 'item-2',
        title: 'Second',
        mp3Key: 'mp3/a2.mp3',
        flacKey: null,
        durationSec: 60,
        isFallback: true,
        fallbackOrder: 1,
        lastFallbackPlayedAt: null,
      },
    ])

    await syncChannelSoundFallbackCache(prismaMock as never, channelId, root, 1)

    expect(downloadToFile).toHaveBeenCalledTimes(1)
    expect(downloadToFile).toHaveBeenCalledWith('mp3/a1.mp3', join(root, channelId, 'mp3__a1.mp3'))
  })

  it('writes m3u entries pointing at local cache paths', async () => {
    await syncChannelSoundFallbackCache(prismaMock as never, channelId, root, 24)

    const m3u = await readFile(join(root, channelId, 'fallback.m3u'), 'utf8')
    expect(m3u).toContain('#EXTINF:120,Live set')
    expect(m3u).toContain(`${join(root, channelId)}/mp3__artist__item-1.mp3`)
  })

  it('returns zero counts when channel is missing', async () => {
    prismaMock.channel.findUnique.mockResolvedValue(null)

    const summary = await syncChannelSoundFallbackCache(prismaMock as never, 'missing', root, 24)

    expect(summary).toEqual({ downloaded: 0, skipped: 0, pruned: 0 })
    expect(downloadToFile).not.toHaveBeenCalled()
  })

  it('M33: skips the pool entirely and writes an empty m3u when fallbackEnabled is false', async () => {
    prismaMock.channel.findUnique.mockResolvedValue({
      slug: 'some-artist',
      fallbackMode: 'shuffle',
      fallbackEnabled: false,
      announcementsEnabled: false,
    })
    prismaMock.curatedRotationItem.findMany.mockResolvedValue([])

    const summary = await syncChannelSoundFallbackCache(prismaMock as never, channelId, root, 24)

    expect(summary.downloaded).toBe(0)
    expect(downloadToFile).not.toHaveBeenCalled()
    const m3u = await readFile(join(root, channelId, 'fallback.m3u'), 'utf8')
    expect(m3u).toContain('no items yet')
  })

  it('downloads and interleaves an AFTER_EVERY system announcement clip into the local cache', async () => {
    prismaMock.announcementClip.findMany.mockResolvedValue([
      {
        id: 'ann-1',
        title: 'System ID',
        audioKey: 'announcements/system/id.mp3',
        durationSec: 5,
        scheduleMode: 'AFTER_EVERY',
        everyNth: null,
      },
    ])

    const summary = await syncChannelSoundFallbackCache(prismaMock as never, channelId, root, 24)

    expect(summary.downloaded).toBe(2)
    expect(downloadToFile).toHaveBeenCalledWith(
      'announcements/system/id.mp3',
      join(root, channelId, 'announcements__system__id.mp3'),
    )
    const m3u = await readFile(join(root, channelId, 'fallback.m3u'), 'utf8')
    expect(m3u).toContain('#EXTINF:5,System ID')
  })

  it('skips and quarantines a 404 track instead of aborting the fallback cache sync', async () => {
    prismaMock.sound.findMany.mockResolvedValue([
      {
        id: 'item-missing',
        title: 'Missing track',
        mp3Key: 'mp3/artist/missing.mp3',
        flacKey: null,
        durationSec: 180,
        isFallback: true,
        fallbackOrder: 0,
        lastFallbackPlayedAt: null,
      },
      {
        id: 'item-good',
        title: 'Good track',
        mp3Key: 'mp3/artist/good.mp3',
        flacKey: null,
        durationSec: 120,
        isFallback: true,
        fallbackOrder: 1,
        lastFallbackPlayedAt: null,
      },
    ])
    objectByteSize.mockImplementation(async (key: string) =>
      key.includes('missing') ? null : 1000,
    )
    downloadToFile.mockImplementation(async (key: string, dest: string) => {
      if (key.includes('missing')) {
        const err = Object.assign(new Error('NoSuchKey'), {
          name: 'NoSuchKey',
          $metadata: { httpStatusCode: 404 },
        })
        throw err
      }
      await writeFile(dest, 'x'.repeat(1000))
    })

    const summary = await syncChannelSoundFallbackCache(prismaMock as never, channelId, root, 24)

    expect(summary.downloaded).toBe(1)
    expect(quarantineUnplayableSound).toHaveBeenCalledWith(
      prismaMock,
      'item-missing',
      expect.stringMatching(/missing/),
    )
    const m3u = await readFile(join(root, channelId, 'fallback.m3u'), 'utf8')
    expect(m3u).not.toContain('Missing track')
    expect(m3u).toContain('#EXTINF:120,Good track')
  })
})
