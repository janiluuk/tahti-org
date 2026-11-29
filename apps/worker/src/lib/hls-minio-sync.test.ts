// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { PutObjectCommand } from '@aws-sdk/client-s3'

const { mockSend } = vi.hoisted(() => ({
  mockSend: vi.fn(),
}))

vi.mock('./minio.js', () => ({
  s3: { send: mockSend },
}))

import { hlsObjectUpToDate, resetHlsUploadCache, syncChannelHlsToMinio } from './hls-minio-sync.js'

describe('syncChannelHlsToMinio', () => {
  const root = join(tmpdir(), `tahti-hls-sync-${process.pid}`)
  const channelId = 'ch-abc'
  const slug = 'demo-artist'

  beforeAll(async () => {
    await mkdir(join(root, channelId, 'stream-mp3-192'), { recursive: true })
    await writeFile(join(root, channelId, 'stream-mp3-192', 'seg.ts'), Buffer.alloc(8))
    await writeFile(join(root, channelId, 'stream-mp3-192.m3u8'), '#EXTM3U\n')
    await writeFile(join(root, channelId, 'stream-aac-320.m3u8'), '#EXTM3U\n')
    await writeFile(join(root, channelId, 'stream.m3u8'), '#EXTM3U\n')
  })

  afterAll(async () => {
    await rm(root, { recursive: true, force: true })
  })

  beforeEach(() => {
    mockSend.mockReset()
    mockSend.mockResolvedValue({})
    resetHlsUploadCache()
  })

  it('uploads segment files under slug prefix', async () => {
    const result = await syncChannelHlsToMinio(root, channelId, slug)
    expect(result.uploaded).toBeGreaterThan(0)
    expect(mockSend.mock.calls.some(([cmd]) => cmd instanceof PutObjectCommand)).toBe(true)
  })

  it('skips segments already mirrored at the same size and mtime', async () => {
    // First pass uploads and records fingerprints.
    await syncChannelHlsToMinio(root, channelId, slug)
    mockSend.mockClear()

    const result = await syncChannelHlsToMinio(root, channelId, slug)
    expect(result.skipped).toBeGreaterThan(0)
    const putKeys = mockSend.mock.calls
      .filter(([cmd]) => cmd instanceof PutObjectCommand)
      .map(([cmd]) => (cmd as PutObjectCommand).input.Key as string)
    // Segments are fingerprint-skipped; playlists always re-PUT.
    expect(putKeys.some((k) => k.endsWith('.ts'))).toBe(false)
    expect(putKeys.some((k) => k.endsWith('.m3u8'))).toBe(true)
    expect(result.uploaded).toBe(putKeys.length)
  })

  it('re-uploads master playlists every sync so prune cannot orphan them', async () => {
    await syncChannelHlsToMinio(root, channelId, slug)
    mockSend.mockClear()
    await syncChannelHlsToMinio(root, channelId, slug)
    const putKeys = mockSend.mock.calls
      .filter(([cmd]) => cmd instanceof PutObjectCommand)
      .map(([cmd]) => (cmd as PutObjectCommand).input.Key as string)
    expect(putKeys).toContain(`${slug}/master.m3u8`)
    expect(putKeys).toContain(`${slug}/master-free.m3u8`)
  })

  it('uploads playlists after segments', async () => {
    await syncChannelHlsToMinio(root, channelId, slug)
    const putKeys = mockSend.mock.calls
      .filter(([cmd]) => cmd instanceof PutObjectCommand)
      .map(([cmd]) => (cmd as PutObjectCommand).input.Key as string)
    const lastSeg = putKeys
      .map((k, i) => ({ k, i }))
      .filter((x) => x.k.endsWith('.ts'))
      .pop()
    const firstPl = putKeys.map((k, i) => ({ k, i })).find((x) => x.k.endsWith('.m3u8'))
    expect(lastSeg && firstPl && lastSeg.i < firstPl.i).toBe(true)
  })

  it('generates a browser-compatible ABR master playlist', async () => {
    await syncChannelHlsToMinio(root, channelId, slug)
    const master = await import('node:fs/promises').then((fs) =>
      fs.readFile(join(root, channelId, 'master.m3u8'), 'utf8'),
    )
    expect(master).toContain('#EXT-X-STREAM-INF:BANDWIDTH=192000,CODECS="mp4a.40.34"')
    expect(master).toContain(
      '#EXT-X-STREAM-INF:BANDWIDTH=320000,AVERAGE-BANDWIDTH=320000,CODECS="mp4a.40.2"',
    )
    expect(master).toContain('stream-aac-320.m3u8')
    const freeMaster = await import('node:fs/promises').then((fs) =>
      fs.readFile(join(root, channelId, 'master-free.m3u8'), 'utf8'),
    )
    expect(freeMaster).not.toContain('stream-aac-320.m3u8')
    expect(freeMaster).toContain('#EXT-X-STREAM-INF:BANDWIDTH=192000,CODECS="mp4a.40.34"')
    expect(freeMaster).not.toContain('CODECS="mp3"')
  })
})

describe('hlsObjectUpToDate', () => {
  beforeEach(() => {
    resetHlsUploadCache()
  })

  it('returns false when nothing has been uploaded yet', () => {
    expect(hlsObjectUpToDate('slug/seg.ts', 100, Date.now())).toBe(false)
  })

  it('returns true after a matching upload is recorded via sync', async () => {
    const root = join(tmpdir(), `tahti-hls-fp-${process.pid}`)
    const channelId = 'ch-fp'
    const slug = 'fp'
    await mkdir(join(root, channelId), { recursive: true })
    await writeFile(join(root, channelId, 'seg.ts'), Buffer.alloc(8))
    mockSend.mockResolvedValue({})
    await syncChannelHlsToMinio(root, channelId, slug)
    const { mtimeMs } = await import('node:fs/promises').then((fs) =>
      fs.stat(join(root, channelId, 'seg.ts')),
    )
    expect(hlsObjectUpToDate(`${slug}/seg.ts`, 8, mtimeMs)).toBe(true)
    await rm(root, { recursive: true, force: true })
  })
})
