// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const PREFIX = 'chan-slug-rename-'

describe('channel address rename', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let cookie: string
  let otherCookie: string
  let channelId: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}a@example.com`,
      username: 'slug-ren-a',
    })
    channelId = artist.channel!.id
    cookie = await sessionCookieFor(prisma, artist.id)
    const other = await createTestArtist(prisma, {
      email: `${PREFIX}b@example.com`,
      username: 'slug-ren-b',
    })
    otherCookie = await sessionCookieFor(prisma, other.id)
  })

  afterAll(async () => {
    await prisma.channelSlugRedirect.deleteMany({ where: { channelId } })
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  const available = (slug: string, c = cookie) =>
    app.inject({
      method: 'GET',
      url: `/api/me/channel/slug-available?slug=${slug}`,
      headers: { cookie: c },
    })
  const rename = (slug: string, c = cookie) =>
    app.inject({
      method: 'PATCH',
      url: '/api/me/channel/slug',
      headers: { cookie: c },
      payload: { slug },
    })

  it('needs a session', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/me/channel/slug-available?slug=x1' })
    expect(res.statusCode).toBe(401)
  })

  it('reports reserved, taken, own and free addresses', async () => {
    expect((await available('admin')).json()).toEqual({ available: false, reason: 'reserved' })
    expect((await available('slug-ren-b')).json()).toEqual({ available: false, reason: 'taken' })
    expect((await available('slug-ren-a')).json()).toEqual({ available: true })
    expect((await available('slug-ren-free')).json()).toEqual({ available: true })
    expect((await available('Bad_Slug')).statusCode).toBe(400)
  })

  it('renames username and channel together, issues a new stream key and a redirect', async () => {
    const res = await rename('slug-ren-new')
    expect(res.statusCode).toBe(200)
    const body = res.json() as {
      slug: string
      rtmpStreamKey: string
      previousSlugRedirectExpiresAt: string | null
    }
    expect(body.slug).toBe('slug-ren-new')
    expect(body.rtmpStreamKey.startsWith('slug-ren-new__')).toBe(true)
    expect(body.previousSlugRedirectExpiresAt).not.toBeNull()

    const channel = await prisma.channel.findUniqueOrThrow({
      where: { id: channelId },
      include: { user: { select: { username: true } } },
    })
    expect(channel.slug).toBe('slug-ren-new')
    expect(channel.user.username).toBe('slug-ren-new')
    expect(channel.liveSourceMount).toBe('/live/slug-ren-new')

    const redirect = await app.inject({ method: 'GET', url: '/api/channels/slug-ren-a/redirect' })
    expect(redirect.statusCode).toBe(200)
    expect(redirect.json()).toEqual({ slug: 'slug-ren-new' })
  })

  it('keeps the old address away from other artists while the redirect runs', async () => {
    expect((await available('slug-ren-a', otherCookie)).json()).toEqual({
      available: false,
      reason: 'recently_released',
    })
    expect((await rename('slug-ren-a', otherCookie)).statusCode).toBe(409)
  })

  it('lets the artist reclaim their old address and drops the self-redirect', async () => {
    const res = await rename('slug-ren-a')
    expect(res.statusCode).toBe(200)
    const redirects = await prisma.channelSlugRedirect.findMany({ where: { channelId } })
    expect(redirects.map((r) => r.oldSlug)).toEqual(['slug-ren-new'])
    expect(
      (await app.inject({ method: 'GET', url: '/api/channels/slug-ren-a/redirect' })).statusCode,
    ).toBe(404)
  })

  it('refuses reserved and taken addresses', async () => {
    expect((await rename('admin')).statusCode).toBe(409)
    expect((await rename('slug-ren-b')).statusCode).toBe(409)
  })

  it('limits renames to five a week', async () => {
    await prisma.channelSlugRedirect.deleteMany({ where: { channelId } })
    await prisma.channelSlugRedirect.createMany({
      data: Array.from({ length: 5 }, (_, i) => ({
        oldSlug: `slug-ren-old${i}`,
        channelId,
        expiresAt: new Date(Date.now() + 86_400_000),
      })),
    })
    const res = await rename('slug-ren-later')
    expect(res.statusCode).toBe(429)
  })
})
