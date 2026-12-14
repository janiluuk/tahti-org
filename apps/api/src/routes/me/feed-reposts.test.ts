// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { buildApp } from '../../server.js'
import { prisma } from '@tahti/db'
import {
  cleanupUsersByEmailPrefix,
  createReadySound,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const PREFIX = 'feed-repost-'

type Item = { kind: string; id: string; soundId?: string; title: string; contentType?: string }

describe('reposts on the feed and in Discover', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let viewerCookie: string
  let trackId: string
  let setId: string
  let hiddenId: string
  let reposterId: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)

    const viewer = await createTestArtist(prisma, {
      email: `${PREFIX}viewer@example.com`,
      username: 'feed-repost-viewer',
    })
    const reposter = await createTestArtist(prisma, {
      email: `${PREFIX}reposter@example.com`,
      username: 'feed-repost-reposter',
      displayName: 'Reposter',
    })
    const stranger = await createTestArtist(prisma, {
      email: `${PREFIX}stranger@example.com`,
      username: 'feed-repost-stranger',
    })
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: 'feed-repost-artist',
      displayName: 'Track Maker',
    })
    reposterId = reposter.id
    viewerCookie = await sessionCookieFor(prisma, viewer.id)

    const channel = await prisma.channel.findUniqueOrThrow({ where: { userId: artist.id } })
    const track = await createReadySound(prisma, channel.id, 'Reposted Track')
    const set = await createReadySound(prisma, channel.id, 'Reposted Set')
    await prisma.sound.update({ where: { id: set.id }, data: { contentType: 'DJ_SET' } })
    const hidden = await createReadySound(prisma, channel.id, 'Private Track')
    await prisma.sound.update({ where: { id: hidden.id }, data: { isPublic: false } })
    trackId = track.id
    setId = set.id
    hiddenId = hidden.id

    await prisma.artistFollow.create({
      data: { followerUserId: viewer.id, artistUserId: reposter.id },
    })
    await prisma.soundRepost.createMany({
      data: [
        { userId: reposter.id, soundId: track.id },
        { userId: reposter.id, soundId: set.id },
        { userId: reposter.id, soundId: hidden.id },
        { userId: stranger.id, soundId: track.id },
        { userId: artist.id, soundId: track.id },
      ],
    })
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('shows tracks and sets a followed person reposted on the member feed', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/me/feed',
      headers: { cookie: viewerCookie },
    })
    expect(res.statusCode).toBe(200)
    const reposts = (res.json().items as Item[]).filter((item) => item.kind === 'repost')
    expect(reposts.map((item) => item.soundId).sort()).toEqual([trackId, setId].sort())
    expect(reposts.every((item) => item.id.startsWith(`${reposterId}:`))).toBe(true)
    expect(reposts.find((item) => item.soundId === setId)?.contentType).toBe('DJ_SET')
    const first = res.json().items.find((item: Item) => item.kind === 'repost')
    expect(first.artist.displayName).toBe('Reposter')
    expect(first.trackArtist.displayName).toBe('Track Maker')
  })

  it('lists recent reposts once per track for Discover, without the artist reposting themself', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/reposts/recent?limit=50' })
    expect(res.statusCode).toBe(200)
    const ours = (res.json().items as Item[]).filter((item) =>
      [trackId, setId, hiddenId].includes(item.soundId ?? ''),
    )
    expect(ours.map((item) => item.soundId).sort()).toEqual([trackId, setId].sort())
  })

  it('rejects an out-of-range limit', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/reposts/recent?limit=500' })
    expect(res.statusCode).toBe(400)
  })
})
