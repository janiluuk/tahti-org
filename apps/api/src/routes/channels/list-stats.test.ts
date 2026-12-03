// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { buildApp } from '../../server.js'
import { prisma } from '@tahti/db'
import { cleanupUsersByEmailPrefix, createTestArtist } from '../../test/helpers.js'
import { deleteRedisKeys, hasTestRedis, useRealRedis } from '../../test/real-redis.js'

const PREFIX = 'channels-list-'

describe('Public channel directory and platform stats', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let liveSlug: string
  let recentSlug: string
  let previewSlug: string
  let liveChannelId: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)

    const liveArtist = await createTestArtist(prisma, {
      email: `${PREFIX}live@example.com`,
      username: `${PREFIX}live`,
      tier: 'ARTIST',
      isMember: true,
      memberNumber: 98410,
    })
    liveSlug = liveArtist.username
    liveChannelId = liveArtist.channel!.id
    await prisma.channel.update({
      where: { id: liveArtist.channel!.id },
      data: { state: 'LIVE', goneLiveAt: new Date() },
    })

    const recentArtist = await createTestArtist(prisma, {
      email: `${PREFIX}recent@example.com`,
      username: `${PREFIX}recent`,
      tier: 'ARTIST',
      isMember: true,
      memberNumber: 98411,
    })
    recentSlug = recentArtist.username
    await prisma.channel.update({
      where: { id: recentArtist.channel!.id },
      // fallbackEnabled: false — otherwise this channel (default true) lands in
      // the "replaying" tier, not "recent" (see list.test.ts for that tier).
      data: {
        state: 'OFFLINE',
        goneLiveAt: new Date(Date.now() - 3600_000),
        fallbackEnabled: false,
      },
    })

    await prisma.broadcast.create({
      data: {
        channelId: liveArtist.channel!.id,
        startedAt: new Date(),
        source: 'ICECAST',
      },
    })

    // A channel mid-preview (testing, encoder connected, never promoted) carries a stale
    // goneLiveAt from a past real broadcast — it must not leak into the public "recent" list.
    const previewArtist = await createTestArtist(prisma, {
      email: `${PREFIX}preview@example.com`,
      username: `${PREFIX}preview`,
      tier: 'ARTIST',
      isMember: true,
      memberNumber: 98412,
    })
    previewSlug = previewArtist.username
    await prisma.channel.update({
      where: { id: previewArtist.channel!.id },
      data: { state: 'PREVIEW', goneLiveAt: new Date(Date.now() - 7200_000) },
    })
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('GET /api/v1/channels returns live and recent cards', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/channels' })
    expect(res.statusCode).toBe(200)

    const body = res.json() as {
      live: Array<{ slug: string; state: string }>
      recent: Array<{ slug: string; state: string }>
    }
    expect(body.live.some((c) => c.slug === liveSlug && c.state === 'LIVE')).toBe(true)
    expect(body.recent.some((c) => c.slug === recentSlug && c.state === 'OFFLINE')).toBe(true)
    expect(body.live[0].slug).toBeTruthy()
    expect(body.live[0].user?.displayName).toBeTruthy()

    expect(body.live.some((c) => c.slug === previewSlug)).toBe(false)
    expect(body.recent.some((c) => c.slug === previewSlug)).toBe(false)
  })

  it('GET /api/v1/stats returns platform counters', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/stats' })
    expect(res.statusCode).toBe(200)

    const body = res.json() as {
      activeArtists: number
      broadcastsThisMonth: number
      totalHours: number
      totalStorageBytes: number
    }
    expect(body.activeArtists).toBeGreaterThanOrEqual(1)
    expect(body.broadcastsThisMonth).toBeGreaterThanOrEqual(1)
    expect(typeof body.totalHours).toBe('number')
    expect(typeof body.totalStorageBytes).toBe('number')
  })
  describe('GET /api/v1/stats cache', () => {
    const totalHours = async () =>
      (await app.inject({ method: 'GET', url: '/api/v1/stats' })).json().totalHours as number
    const addHours = (hours: number) =>
      prisma.channel.update({
        where: { id: liveChannelId },
        data: { totalLiveHours: { increment: hours } },
      })

    it('recomputes every request without Redis', async () => {
      const before = await totalHours()
      await addHours(10)
      expect(await totalHours()).toBe(before + 10)
    })

    it.skipIf(!hasTestRedis)('reuses the cached counters until the key expires', async () => {
      const restore = await useRealRedis()
      try {
        await deleteRedisKeys('v1-stats')
        const first = await totalHours()
        await addHours(100)
        expect(await totalHours()).toBe(first)

        await deleteRedisKeys('v1-stats')
        expect(await totalHours()).toBe(first + 100)
      } finally {
        await deleteRedisKeys('v1-stats')
        await restore()
      }
    })
  })
})
