// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import Fastify from 'fastify'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { prisma } from '@tahti/db'
import { cleanupUsersByEmailPrefix, createTestArtist } from '../../test/helpers.js'
import { signPrivateHlsPath } from '../../lib/private-hls-signed-url.js'
import { hlsPlaylistRoute } from './hls-playlist.js'

const PREFIX = 'hls-playlist-test-'
const SECRET = 'hls-playlist-unit-secret'
const PLAYLIST =
  '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\nseg-001.ts\n#EXTINF:4.0,\nseg-002.ts\n'

describe('GET /internal/hls-playlist', () => {
  const app = Fastify()
  const read = vi.fn(async (key: string) => (key.endsWith('index.m3u8') ? PLAYLIST : null))
  let slug: string
  const prevSecret = process.env.PRIVATE_HLS_SIGNING_SECRET

  beforeAll(async () => {
    process.env.PRIVATE_HLS_SIGNING_SECRET = SECRET
    app.decorate('prisma', prisma)
    await app.register(hlsPlaylistRoute(read))
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: 'hls-playlist-artist',
    })
    slug = artist.channel!.slug
    await prisma.broadcast.create({
      data: {
        channelId: artist.channel!.id,
        source: 'RTMP',
        visibility: 'PRIVATE',
        startedAt: new Date(),
      },
    })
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

  const get = (uri: string) =>
    app.inject({
      method: 'GET',
      url: '/internal/hls-playlist',
      headers: { 'x-forwarded-uri': uri },
    })

  it('stamps the signature onto every segment of a signed PRIVATE playlist', async () => {
    const expires = Math.floor(Date.now() / 1000) + 900
    const md5 = signPrivateHlsPath(`/${slug}/index.m3u8`, SECRET, expires)
    const res = await get(`/${slug}/index.m3u8?md5=${md5}&expires=${expires}`)
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toContain('application/vnd.apple.mpegurl')
    expect(res.headers['cache-control']).toBe('no-store')
    expect(read).toHaveBeenCalledWith(`${slug}/index.m3u8`)
    const segments = res.body.split('\n').filter((line) => line.startsWith('seg-'))
    expect(segments).toEqual([
      `seg-001.ts?md5=${encodeURIComponent(md5)}&expires=${expires}`,
      `seg-002.ts?md5=${encodeURIComponent(md5)}&expires=${expires}`,
    ])
    expect(res.body).toContain('#EXT-X-TARGETDURATION:4')
  })

  it('refuses an unsigned or badly signed PRIVATE playlist', async () => {
    expect((await get(`/${slug}/index.m3u8`)).statusCode).toBe(403)
    const expires = Math.floor(Date.now() / 1000) + 900
    expect((await get(`/${slug}/index.m3u8?md5=nope&expires=${expires}`)).statusCode).toBe(403)
  })

  it('only serves playlists that exist', async () => {
    const expires = Math.floor(Date.now() / 1000) + 900
    const segMd5 = signPrivateHlsPath(`/${slug}/index.m3u8`, SECRET, expires)
    expect((await get(`/${slug}/seg-001.ts?md5=${segMd5}&expires=${expires}`)).statusCode).toBe(400)
    const masterMd5 = signPrivateHlsPath(`/${slug}/master.m3u8`, SECRET, expires)
    expect((await get(`/${slug}/master.m3u8?md5=${masterMd5}&expires=${expires}`)).statusCode).toBe(
      404,
    )
  })
})
