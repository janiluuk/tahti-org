// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'

vi.mock('../../lib/minio.js', () => ({
  presignedGetUrl: vi.fn().mockResolvedValue('https://minio.test/get'),
}))

import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import { cleanupUsersByEmailPrefix, createTestArtist } from '../../test/helpers.js'
import { deleteRedisKeys, hasTestRedis, useRealRedis } from '../../test/real-redis.js'

const PREFIX = 'latest-tracks-'

describe('/api/discover/latest-tracks', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let newestId: string
  let olderId: string
  let unlistedId: string
  let differentGenreId: string
  let suspendedId: string
  let channelId: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)

    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: `${PREFIX}artist`,
      displayName: 'Latest Tracks Artist',
    })
    channelId = artist.channel!.id

    const older = await prisma.sound.create({
      data: {
        channelId: artist.channel!.id,
        title: 'Older track',
        genre: 'Techno',
        status: 'READY',
        isPublic: true,
        mp3Key: `${PREFIX}older.mp3`,
        releasedAt: new Date('2025-01-01'),
      },
    })
    olderId = older.id

    const newest = await prisma.sound.create({
      data: {
        channelId: artist.channel!.id,
        title: 'Newest track',
        genre: 'Techno',
        status: 'READY',
        isPublic: true,
        mp3Key: `${PREFIX}newest.mp3`,
        releasedAt: new Date('2025-06-01'),
      },
    })
    newestId = newest.id

    const unlisted = await prisma.sound.create({
      data: {
        channelId: artist.channel!.id,
        title: 'Private track',
        genre: 'Techno',
        status: 'READY',
        isPublic: false,
        mp3Key: `${PREFIX}private.mp3`,
        releasedAt: new Date('2025-07-01'),
      },
    })
    unlistedId = unlisted.id

    const otherGenre = await prisma.sound.create({
      data: {
        channelId: artist.channel!.id,
        title: 'Ambient track',
        genre: 'Ambient',
        status: 'READY',
        isPublic: true,
        mp3Key: `${PREFIX}ambient.mp3`,
        releasedAt: new Date('2025-08-01'),
      },
    })
    differentGenreId = otherGenre.id

    const suspended = await createTestArtist(prisma, {
      email: `${PREFIX}suspended@example.com`,
      username: `${PREFIX}suspended`,
    })
    await prisma.user.update({
      where: { id: suspended.id },
      data: { suspendedAt: new Date(), suspendReason: 'test' },
    })
    const suspendedTrack = await prisma.sound.create({
      data: {
        channelId: suspended.channel!.id,
        title: 'Suspended artist track',
        genre: 'Techno',
        status: 'READY',
        isPublic: true,
        mp3Key: `${PREFIX}suspended.mp3`,
        releasedAt: new Date('2025-09-01'),
      },
    })
    suspendedId = suspendedTrack.id
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('lists public ready tracks newest-first, excluding unlisted ones', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/discover/latest-tracks' })
    expect(res.statusCode).toBe(200)
    const ids = res.json().items.map((i: { soundId: string }) => i.soundId)
    expect(ids).not.toContain(unlistedId)
    expect(ids).not.toContain(suspendedId)
    expect(ids.indexOf(differentGenreId)).toBeLessThan(ids.indexOf(newestId))
    expect(ids.indexOf(newestId)).toBeLessThan(ids.indexOf(olderId))
  })

  it('carries genre, waveform, the download flag and public totals', async () => {
    await prisma.sound.update({ where: { id: newestId }, data: { peaks: [5, 120, 240] } })
    await prisma.listenEvent.create({
      data: { soundId: newestId, dedupeKey: 'lt1', dayBucket: '2026-10-01' },
    })
    const res = await app.inject({ method: 'GET', url: '/api/discover/latest-tracks?limit=50' })
    const item = res.json().items.find((i: { soundId: string }) => i.soundId === newestId)
    expect(item).toMatchObject({
      genre: 'Techno',
      peaks: [5, 120, 240],
      downloadsEnabled: true,
      likeCount: 0,
      playCount: 1,
      downloadCount: 0,
      commentCount: 0,
    })
    expect(item.createdAt).toEqual(expect.any(String))
  })

  it('filters by genre', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/discover/latest-tracks?genre=Ambient',
    })
    expect(res.statusCode).toBe(200)
    const ids = res.json().items.map((i: { soundId: string }) => i.soundId)
    expect(ids).toEqual([differentGenreId])
  })

  it('returns 400 for an invalid contentTypes value', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/discover/latest-tracks?contentTypes=NONSENSE',
    })
    expect(res.statusCode).toBe(400)
  })

  it('caps limit to the maximum', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/discover/latest-tracks?limit=999',
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().items.length).toBeLessThanOrEqual(50)
  })
  describe('response cache', () => {
    const genre = `${PREFIX}cached`
    const url = `/api/discover/latest-tracks?genre=${genre}`
    let n = 0
    const addTrack = async () => {
      n += 1
      const sound = await prisma.sound.create({
        data: {
          channelId,
          title: `Cached ${n}`,
          genre,
          status: 'READY',
          isPublic: true,
          mp3Key: `${PREFIX}cached-${n}.mp3`,
          releasedAt: new Date(Date.UTC(2026, 0, n)),
        },
      })
      return sound.id
    }
    const listedIds = async () =>
      (await app.inject({ method: 'GET', url }))
        .json()
        .items.map((i: { soundId: string }) => i.soundId)

    it('serves a new track straight away without Redis', async () => {
      const id = await addTrack()
      expect(await listedIds()).toContain(id)
    })

    it.skipIf(!hasTestRedis)('reuses a cached list until the key expires', async () => {
      const restore = await useRealRedis()
      try {
        await deleteRedisKeys('latest-tracks:')
        const first = await listedIds()
        const added = await addTrack()
        const hit = await listedIds()
        expect(hit).toEqual(first)
        expect(hit).not.toContain(added)

        await deleteRedisKeys('latest-tracks:')
        expect(await listedIds()).toContain(added)
      } finally {
        await deleteRedisKeys('latest-tracks:')
        await restore()
      }
    })
  })
})
