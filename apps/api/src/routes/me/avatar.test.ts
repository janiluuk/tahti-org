// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { buildApp } from '../../server.js'
import { prisma } from '@tahti/db'
import {
  cleanupUsersByEmailPrefix,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

vi.mock('../../lib/image-renditions.js', () => ({
  processStoredImage: async () => ({ ok: true }),
  storeFetchedImage: async () => ({ ok: true }),
  deleteImageRenditions: async () => undefined,
}))

const PREFIX = 'avatar-route-'

describe('avatar upload routes', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let cookie: string
  let username: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)

    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: 'avatar-route-user',
      tier: 'ARTIST',
      isMember: true,
      memberNumber: 98543,
    })
    username = artist.username
    cookie = await sessionCookieFor(prisma, artist.id)
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
    vi.unstubAllGlobals()
  })

  it('POST prepare returns a presigned upload URL scoped to the artist', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/profile/avatar/prepare',
      headers: { cookie },
      payload: { filename: 'me.jpg', contentType: 'image/jpeg' },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { uploadKey: string; uploadUrl: string }
    expect(body.uploadKey).toContain(`avatars/${username}/avatar-`)
    expect(body.uploadUrl).toMatch(/^https?:\/\//)
  })

  it('POST complete rejects an upload key belonging to a different account', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/profile/avatar/complete',
      headers: { cookie },
      payload: { uploadKey: 'avatars/someone-else/avatar-x.jpg' },
    })
    expect(res.statusCode).toBe(403)
  })

  it('POST complete persists avatarUrl for an owned upload key', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/profile/avatar/complete',
      headers: { cookie },
      payload: { uploadKey: `avatars/${username}/avatar-abc12345.jpg` },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().avatarUrl).toContain(`avatars/${username}/avatar-abc12345.jpg`)
  })

  it('POST prepare accepts image/gif', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/profile/avatar/prepare',
      headers: { cookie },
      payload: { filename: 'me.gif', contentType: 'image/gif' },
    })
    expect(res.statusCode).toBe(200)
  })

  it('POST complete with a posterUploadKey persists both avatarUrl and avatarPosterUrl', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/profile/avatar/complete',
      headers: { cookie },
      payload: {
        uploadKey: `avatars/${username}/avatar-gif12345.gif`,
        posterUploadKey: `avatars/${username}/avatar-poster1234.jpg`,
      },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { avatarUrl: string; avatarPosterUrl: string }
    expect(body.avatarUrl).toContain('avatar-gif12345.gif')
    expect(body.avatarPosterUrl).toContain('avatar-poster1234.jpg')
  })

  it('POST complete without a posterUploadKey clears any previous avatarPosterUrl', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/profile/avatar/complete',
      headers: { cookie },
      payload: { uploadKey: `avatars/${username}/avatar-static123.jpg` },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().avatarPosterUrl).toBeNull()

    const user = await prisma.user.findUnique({
      where: { username },
      select: { avatarPosterUrl: true },
    })
    expect(user?.avatarPosterUrl).toBeNull()
  })

  it('POST complete rejects a posterUploadKey belonging to a different account', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/profile/avatar/complete',
      headers: { cookie },
      payload: {
        uploadKey: `avatars/${username}/avatar-abc.gif`,
        posterUploadKey: 'avatars/someone-else/avatar-poster.jpg',
      },
    })
    expect(res.statusCode).toBe(403)
  })

  it('GET proxy rejects a non-image content-type', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response('not an image', { status: 200, headers: { 'content-type': 'text/html' } }),
        ),
    )
    const res = await app.inject({
      method: 'GET',
      url: '/api/me/profile/avatar/proxy?url=https://example.com/page.html',
      headers: { cookie },
    })
    expect(res.statusCode).toBe(415)
  })

  it('GET proxy rejects an oversized image', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('', {
          status: 200,
          headers: { 'content-type': 'image/jpeg', 'content-length': String(50 * 1024 * 1024) },
        }),
      ),
    )
    const res = await app.inject({
      method: 'GET',
      url: '/api/me/profile/avatar/proxy?url=https://example.com/huge.jpg',
      headers: { cookie },
    })
    expect(res.statusCode).toBe(413)
  })

  it('GET proxy rejects an invalid URL', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/me/profile/avatar/proxy?url=not-a-url',
      headers: { cookie },
    })
    expect(res.statusCode).toBe(400)
  })

  it('GET proxy rejects a private/loopback address (SSRF)', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/me/profile/avatar/proxy?url=http://127.0.0.1/secret.jpg',
      headers: { cookie },
    })
    expect(res.statusCode).toBe(422)
    expect(res.json().error).toMatch(/disallowed|resolve/i)
  })

  it('GET proxy rejects redirects', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(null, {
          status: 302,
          headers: { location: 'http://127.0.0.1/secret.jpg' },
        }),
      ),
    )
    const res = await app.inject({
      method: 'GET',
      url: '/api/me/profile/avatar/proxy?url=https://example.com/redir.jpg',
      headers: { cookie },
    })
    expect(res.statusCode).toBe(422)
    expect(res.json().error).toMatch(/Redirect/i)
  })

  it('requires auth on all three routes', async () => {
    const prepare = await app.inject({
      method: 'POST',
      url: '/api/me/profile/avatar/prepare',
      payload: { filename: 'a.jpg', contentType: 'image/jpeg' },
    })
    expect(prepare.statusCode).toBe(401)

    const complete = await app.inject({
      method: 'POST',
      url: '/api/me/profile/avatar/complete',
      payload: { uploadKey: 'avatars/x/a.jpg' },
    })
    expect(complete.statusCode).toBe(401)

    const proxy = await app.inject({
      method: 'GET',
      url: '/api/me/profile/avatar/proxy?url=https://example.com/a.jpg',
    })
    expect(proxy.statusCode).toBe(401)
  })
})

describe('backdrop upload routes', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let cookie: string
  let username: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)

    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}backdrop@example.com`,
      username: 'avatar-route-backdrop-user',
      tier: 'ARTIST',
      isMember: true,
      memberNumber: 98544,
    })
    username = artist.username
    cookie = await sessionCookieFor(prisma, artist.id)
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('POST prepare returns a presigned upload URL scoped to the artist', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/profile/backdrop/prepare',
      headers: { cookie },
      payload: { filename: 'banner.jpg', contentType: 'image/jpeg' },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { uploadKey: string; uploadUrl: string }
    expect(body.uploadKey).toContain(`avatars/${username}/backdrop-`)
    expect(body.uploadUrl).toMatch(/^https?:\/\//)
  })

  it('POST complete rejects an upload key belonging to a different account', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/profile/backdrop/complete',
      headers: { cookie },
      payload: { uploadKey: 'avatars/someone-else/backdrop-x.jpg' },
    })
    expect(res.statusCode).toBe(403)
  })

  it('POST complete persists backdropUrl for an owned upload key', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/profile/backdrop/complete',
      headers: { cookie },
      payload: { uploadKey: `avatars/${username}/backdrop-abc12345.jpg` },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().backdropUrl).toContain(`avatars/${username}/backdrop-abc12345.jpg`)

    const stored = await prisma.user.findUnique({
      where: { username },
      select: { backdropUrl: true },
    })
    expect(stored?.backdropUrl).toContain(`avatars/${username}/backdrop-abc12345.jpg`)
  })

  it('requires auth on both routes', async () => {
    const prepare = await app.inject({
      method: 'POST',
      url: '/api/me/profile/backdrop/prepare',
      payload: { filename: 'a.jpg', contentType: 'image/jpeg' },
    })
    expect(prepare.statusCode).toBe(401)

    const complete = await app.inject({
      method: 'POST',
      url: '/api/me/profile/backdrop/complete',
      payload: { uploadKey: 'avatars/x/backdrop-a.jpg' },
    })
    expect(complete.statusCode).toBe(401)
  })
})
