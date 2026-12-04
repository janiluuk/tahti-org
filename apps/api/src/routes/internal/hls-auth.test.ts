// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../server.js'
import { prisma } from '@tahti/db'
import { cleanupUsersByEmailPrefix, createTestArtist } from '../../test/helpers.js'
import { signPrivateHlsPath } from '../../lib/private-hls-signed-url.js'

const PREFIX = 'hls-auth-test-'
const SECRET = 'hls-auth-unit-secret'

describe('GET /internal/hls-auth', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let slug: string
  const prevSecret = process.env.PRIVATE_HLS_SIGNING_SECRET

  beforeAll(async () => {
    process.env.PRIVATE_HLS_SIGNING_SECRET = SECRET
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)

    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: 'hls-auth-artist',
      tier: 'ARTIST',
      isMember: true,
      memberNumber: 98401,
    })
    slug = artist.channel!.slug
  })

  afterAll(async () => {
    await prisma.broadcast.deleteMany({
      where: { channel: { user: { email: { startsWith: PREFIX } } } },
    })
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
    if (prevSecret === undefined) delete process.env.PRIVATE_HLS_SIGNING_SECRET
    else process.env.PRIVATE_HLS_SIGNING_SECRET = prevSecret
  })

  it('allows a public mount without a signature', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/internal/hls-auth',
      headers: { 'x-forwarded-uri': `/${slug}/master.m3u8` },
    })
    expect(res.statusCode).toBe(200)
  })

  it('rejects an unsigned PRIVATE mount', async () => {
    const channel = await prisma.channel.findFirstOrThrow({ where: { slug } })
    await prisma.broadcast.create({
      data: {
        channelId: channel.id,
        source: 'RTMP',
        visibility: 'PRIVATE',
        startedAt: new Date(),
      },
    })

    const denied = await app.inject({
      method: 'GET',
      url: '/internal/hls-auth',
      headers: { 'x-forwarded-uri': `/${slug}/master.m3u8` },
    })
    expect(denied.statusCode).toBe(403)

    const expires = Math.floor(Date.now() / 1000) + 900
    const md5 = signPrivateHlsPath(`/${slug}/master.m3u8`, SECRET, expires)
    const allowed = await app.inject({
      method: 'GET',
      url: '/internal/hls-auth',
      headers: {
        'x-forwarded-uri': `/${slug}/master.m3u8?md5=${md5}&expires=${expires}`,
      },
    })
    expect(allowed.statusCode).toBe(200)

    const segment = await app.inject({
      method: 'GET',
      url: '/internal/hls-auth',
      headers: {
        'x-forwarded-uri': `/${slug}/seg-001.ts?md5=${md5}&expires=${expires}`,
      },
    })
    expect(segment.statusCode).toBe(200)
  })
})
