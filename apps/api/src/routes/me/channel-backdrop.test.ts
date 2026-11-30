// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'

const { headObjectSize, deleteObject, enqueueTranscodeBackdropVideo } = vi.hoisted(() => ({
  headObjectSize: vi.fn(),
  deleteObject: vi.fn(),
  enqueueTranscodeBackdropVideo: vi.fn(),
}))
vi.mock('../../lib/minio.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/minio.js')>()
  return { ...actual, headObjectSize, deleteObject }
})
vi.mock('../../lib/queue.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/queue.js')>()
  return { ...actual, enqueueTranscodeBackdropVideo }
})

import { buildApp } from '../../server.js'
import { prisma } from '@tahti/db'
import { CHANNEL_BACKDROP_MAX_BYTES } from '@tahti/shared'
import {
  cleanupUsersByEmailPrefix,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const PREFIX = 'channel-backdrop-route-'

describe('channel backdrop upload routes', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let cookie: string
  let username: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)

    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: 'channel-backdrop-route-user',
      tier: 'ARTIST',
      isMember: true,
      memberNumber: 98545,
    })
    username = artist.username
    cookie = await sessionCookieFor(prisma, artist.id)
  })

  beforeEach(() => {
    headObjectSize.mockReset()
    deleteObject.mockReset().mockResolvedValue(undefined)
    enqueueTranscodeBackdropVideo.mockReset().mockResolvedValue(undefined)
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
    vi.unstubAllGlobals()
  })

  it('POST prepare accepts a video file and returns a presigned URL scoped to the account', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/channel/video-background/prepare',
      headers: { cookie },
      payload: { filename: 'loop.mp4', contentType: 'video/mp4', fileSizeBytes: 1024 },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { uploadKey: string; uploadUrl: string }
    expect(body.uploadKey).toContain(`channel-backdrops/${username}/`)
    expect(body.uploadUrl).toMatch(/^https?:\/\//)
  })

  it('POST prepare also accepts a static image file (same backdrop slot)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/channel/video-background/prepare',
      headers: { cookie },
      payload: { filename: 'backdrop.png', contentType: 'image/png', fileSizeBytes: 1024 },
    })
    expect(res.statusCode).toBe(200)
  })

  it('POST prepare rejects an unsupported content type', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/channel/video-background/prepare',
      headers: { cookie },
      payload: { filename: 'x.pdf', contentType: 'application/pdf', fileSizeBytes: 1024 },
    })
    expect(res.statusCode).toBe(400)
  })

  it('POST prepare rejects a declared size over the backdrop cap', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/channel/video-background/prepare',
      headers: { cookie },
      payload: {
        filename: 'loop.mp4',
        contentType: 'video/mp4',
        fileSizeBytes: CHANNEL_BACKDROP_MAX_BYTES + 1,
      },
    })
    expect(res.statusCode).toBe(400)
  })

  it('POST complete rejects an upload key belonging to a different account', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/channel/video-background/complete',
      headers: { cookie },
      payload: { uploadKey: 'channel-backdrops/someone-else/x.mp4' },
    })
    expect(res.statusCode).toBe(403)
  })

  it('POST complete returns a videoBackgroundUrl for an owned video and queues its renditions', async () => {
    headObjectSize.mockResolvedValue(4 * 1024 * 1024)
    const uploadKey = `channel-backdrops/${username}/loop-abc123.mp4`
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/channel/video-background/complete',
      headers: { cookie },
      payload: { uploadKey },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().videoBackgroundUrl).toContain(uploadKey)
    expect(headObjectSize).toHaveBeenCalledWith(uploadKey)
    expect(enqueueTranscodeBackdropVideo).toHaveBeenCalledWith(uploadKey)
    expect(deleteObject).not.toHaveBeenCalled()
  })

  it('POST complete rejects a video that was never uploaded', async () => {
    headObjectSize.mockResolvedValue(null)
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/channel/video-background/complete',
      headers: { cookie },
      payload: { uploadKey: `channel-backdrops/${username}/missing.webm` },
    })
    expect(res.statusCode).toBe(400)
    expect(enqueueTranscodeBackdropVideo).not.toHaveBeenCalled()
  })

  it('POST complete deletes an oversized video and returns 413', async () => {
    headObjectSize.mockResolvedValue(CHANNEL_BACKDROP_MAX_BYTES + 1)
    const uploadKey = `channel-backdrops/${username}/huge.MOV`
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/channel/video-background/complete',
      headers: { cookie },
      payload: { uploadKey },
    })
    expect(res.statusCode).toBe(413)
    expect(deleteObject).toHaveBeenCalledWith(uploadKey)
    expect(enqueueTranscodeBackdropVideo).not.toHaveBeenCalled()
  })

  it('POST complete rejects a rendition key as the uploaded backdrop', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/channel/video-background/complete',
      headers: { cookie },
      payload: { uploadKey: `channel-backdrops/${username}/loop.mp4.h720.mp4` },
    })
    expect(res.statusCode).toBe(400)
    expect(headObjectSize).not.toHaveBeenCalled()
    expect(enqueueTranscodeBackdropVideo).not.toHaveBeenCalled()
  })

  it('POST complete leaves an image backdrop as is (no size check, no transcode)', async () => {
    const uploadKey = `channel-backdrops/${username}/still.png`
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/channel/video-background/complete',
      headers: { cookie },
      payload: { uploadKey },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().videoBackgroundUrl).toContain(uploadKey)
    expect(headObjectSize).not.toHaveBeenCalled()
    expect(enqueueTranscodeBackdropVideo).not.toHaveBeenCalled()
  })
})
