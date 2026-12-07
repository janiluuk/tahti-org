// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/json-cache.js', () => ({
  getCachedJson: vi.fn(async (_key: string, _ttl: number, load: () => Promise<unknown>) => load()),
}))

import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createReadySound,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const PREFIX = 'manage-stats-route-'

describe('GET /api/channels/:slug/manage-stats', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let slug: string
  let ownerCookie: string
  let boardCookie: string
  let otherCookie: string

  beforeAll(async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ numClients: 4 }), { status: 200 })),
    )
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const owner = await createTestArtist(prisma, {
      email: `${PREFIX}owner@example.com`,
      username: `${PREFIX}owner`,
    })
    const board = await createTestArtist(prisma, {
      email: `${PREFIX}board@example.com`,
      username: `${PREFIX}board`,
      isBoard: true,
    })
    const other = await createTestArtist(prisma, {
      email: `${PREFIX}other@example.com`,
      username: `${PREFIX}other`,
    })
    ownerCookie = await sessionCookieFor(prisma, owner.id)
    boardCookie = await sessionCookieFor(prisma, board.id)
    otherCookie = await sessionCookieFor(prisma, other.id)
    const channel = await prisma.channel.update({
      where: { id: owner.channel!.id },
      data: { listenerPeak: 12, totalPlays: 345 },
      select: { id: true, slug: true },
    })
    slug = channel.slug
    const liked = await createReadySound(prisma, channel.id, 'Liked')
    const rotation = await createReadySound(prisma, channel.id, 'Rotation')
    await prisma.sound.update({ where: { id: rotation.id }, data: { isFallback: true } })
    await prisma.soundLike.create({ data: { userId: other.id, soundId: liked.id } })
    await prisma.soundRepost.create({ data: { userId: board.id, soundId: liked.id } })
  })

  afterAll(async () => {
    vi.unstubAllGlobals()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  const stats = (cookie?: string, target = slug) =>
    app.inject({
      method: 'GET',
      url: `/api/channels/${target}/manage-stats`,
      headers: cookie ? { cookie } : {},
    })

  it('shows the owner the channel totals while off air', async () => {
    const res = await stats(ownerCookie)
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({
      audioBitrateKbps: null,
      signalConnected: false,
      listeners: 4,
      listenerPeak: 12,
      plays: 345,
      likes: 1,
      reposts: 1,
      liveDurationSec: null,
      rotationTrackCount: 1,
    })
  })

  it('lets a board member in and keeps other accounts out', async () => {
    expect((await stats(boardCookie)).statusCode).toBe(200)
    expect((await stats(otherCookie)).statusCode).toBe(403)
    expect((await stats()).statusCode).toBe(401)
    expect((await stats(ownerCookie, `${PREFIX}missing`)).statusCode).toBe(404)
  })
})
