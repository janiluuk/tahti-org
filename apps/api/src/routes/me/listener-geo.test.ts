// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/hls-listener-geo.js', () => ({
  fetchMeasuredHlsListenersByCountry: vi.fn(async () => ({ FI: 2, DE: 1 })),
  fetchAllHlsListenersByCountry: vi.fn(async () => ({})),
}))

import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createReadySound,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const PREFIX = 'listener-geo-route-'

describe('GET /api/me/listener-geo', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let artistCookie: string
  let listenerCookie: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: `${PREFIX}artist`,
    })
    const listener = await createTestArtist(prisma, {
      email: `${PREFIX}listener@example.com`,
      username: `${PREFIX}listener`,
    })
    await prisma.channel.delete({ where: { userId: listener.id } })
    artistCookie = await sessionCookieFor(prisma, artist.id)
    listenerCookie = await sessionCookieFor(prisma, listener.id)
    const channelId = artist.channel!.id
    const sound = await createReadySound(prisma, channelId, 'Geo track')
    const download = (countryCode: string | null, daysAgo: number) => ({
      channelId,
      soundId: sound.id,
      format: 'mp3',
      byFingerprint: `${PREFIX}fp`,
      byIpHash: `${PREFIX}ip`,
      countryCode,
      createdAt: new Date(Date.now() - daysAgo * 86_400_000),
    })
    await prisma.download.createMany({
      data: [
        download('FI', 1),
        download('SE', 2),
        download('SE', 20),
        download(null, 1),
        download('US', 60),
      ],
    })
    const listen = (countryCode: string, isBot: boolean) => ({
      channelId,
      byFingerprint: `${PREFIX}${Math.random()}`,
      byIpHash: `${PREFIX}ip`,
      source: 'TAHTI_RADIO' as const,
      countryCode,
      isBot,
      startedAt: new Date(Date.now() - 86_400_000),
      lastSeenAt: new Date(),
    })
    await prisma.listenSession.createMany({
      data: [listen('EE', false), listen('EE', false), listen('CN', true)],
    })
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  const geo = async (cookie: string, query = '') => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/me/listener-geo${query}`,
      headers: { cookie },
    })
    return res
  }

  it('needs a session and a valid period', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/me/listener-geo' })).statusCode).toBe(401)
    expect((await geo(artistCookie, '?period=1y')).statusCode).toBe(400)
  })

  it('adds downloads, web listens (no bots) and measured stream listeners per country inside the period', async () => {
    const week = await geo(artistCookie, '?period=7d')
    expect(week.statusCode).toBe(200)
    const counts = (period: { geo: Array<{ countryCode: string; count: number }> }) =>
      Object.fromEntries(period.geo.map((point) => [point.countryCode, point.count]))
    expect(week.json().period).toBe('7d')
    expect(counts(week.json())).toEqual({ FI: 3, SE: 1, DE: 1, EE: 2 })
    expect(counts((await geo(artistCookie)).json())).toEqual({ FI: 3, SE: 2, DE: 1, EE: 2 })
    expect(counts((await geo(artistCookie, '?period=all')).json())).toEqual({
      FI: 3,
      SE: 2,
      DE: 1,
      US: 1,
      EE: 2,
    })
  })

  it('is empty for an account without a channel', async () => {
    const res = await geo(listenerCookie)
    expect(res.statusCode).toBe(200)
    expect(res.json().geo).toEqual([])
  })
})
