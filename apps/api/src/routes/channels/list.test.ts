// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { buildApp } from '../../server.js'
import { prisma } from '@tahti/db'
import { invalidateCachedJson } from '../../lib/json-cache.js'
import { cleanupUsersByEmailPrefix, createTestArtist } from '../../test/helpers.js'

const PREFIX = 'channel-list-test-'

describe('GET /api/v1/channels — live / replaying / recent tiers', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let liveSlug: string
  let replayingSlug: string
  let recentSlug: string
  let deletedSlug: string
  let silentSlug: string
  let staleSlug: string
  let pendingSlug: string
  let emptySlug: string

  const airingNow = {
    nowPlayingTitle: 'Rotation Track',
    nowPlayingArtistName: 'Rotation Artist',
    nowPlayingUpdatedAt: new Date(),
  }

  async function createSound(channelId: string, opts: { isPublic: boolean }) {
    await prisma.sound.create({
      data: {
        channelId,
        title: 'Rotation Track',
        rawKey: `raw/${channelId}/track.mp3`,
        mp3Key: `mp3/${channelId}/track.mp3`,
        fileSizeBytes: 0,
        durationSec: 180,
        status: 'READY',
        isPublic: opts.isPublic,
      },
    })
  }

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await invalidateCachedJson('channels:list')

    const liveArtist = await createTestArtist(prisma, {
      email: `${PREFIX}live@example.com`,
      username: `${PREFIX}live`,
      tier: 'ARTIST',
    })
    liveSlug = liveArtist.channel!.slug
    await prisma.channel.update({
      where: { id: liveArtist.channel!.id },
      data: { state: 'LIVE', goneLiveAt: new Date() },
    })

    // Not live, but airing its own 24/7 sound rotation right now — REPLAY tier.
    const replayingArtist = await createTestArtist(prisma, {
      email: `${PREFIX}replaying@example.com`,
      username: `${PREFIX}replaying`,
      tier: 'ARTIST',
    })
    replayingSlug = replayingArtist.channel!.slug
    await prisma.channel.update({
      where: { id: replayingArtist.channel!.id },
      data: { state: 'LIVE', goneLiveAt: null, fallbackEnabled: true, ...airingNow },
    })
    await createSound(replayingArtist.channel!.id, { isPublic: true })

    // Rotation running, but every sound is private: Liquidsoap airs silence.
    const silentArtist = await createTestArtist(prisma, {
      email: `${PREFIX}silent@example.com`,
      username: `${PREFIX}silent`,
      tier: 'ARTIST',
    })
    silentSlug = silentArtist.channel!.slug
    await prisma.channel.update({
      where: { id: silentArtist.channel!.id },
      data: { state: 'LIVE', goneLiveAt: null, fallbackEnabled: true, ...airingNow },
    })
    await createSound(silentArtist.channel!.id, { isPublic: false })

    // Has a playable sound, but nothing has aired for longer than two minutes.
    const staleArtist = await createTestArtist(prisma, {
      email: `${PREFIX}stale@example.com`,
      username: `${PREFIX}stale`,
      tier: 'ARTIST',
    })
    staleSlug = staleArtist.channel!.slug
    await prisma.channel.update({
      where: { id: staleArtist.channel!.id },
      data: {
        state: 'LIVE',
        goneLiveAt: null,
        fallbackEnabled: true,
        ...airingNow,
        nowPlayingUpdatedAt: new Date(Date.now() - 10 * 60 * 1000),
      },
    })
    await createSound(staleArtist.channel!.id, { isPublic: true })

    // Rotation enabled but not started yet: no stream to play from the card.
    const pendingArtist = await createTestArtist(prisma, {
      email: `${PREFIX}pending@example.com`,
      username: `${PREFIX}pending`,
      tier: 'ARTIST',
    })
    pendingSlug = pendingArtist.channel!.slug
    await prisma.channel.update({
      where: { id: pendingArtist.channel!.id },
      data: { state: 'OFFLINE', goneLiveAt: new Date(), fallbackEnabled: true, ...airingNow },
    })
    await createSound(pendingArtist.channel!.id, { isPublic: true })

    // Rotation enabled, but the artist has no public sound for it to play.
    const emptyArtist = await createTestArtist(prisma, {
      email: `${PREFIX}empty@example.com`,
      username: `${PREFIX}empty`,
      tier: 'ARTIST',
    })
    emptySlug = emptyArtist.channel!.slug
    await prisma.channel.update({
      where: { id: emptyArtist.channel!.id },
      data: { state: 'OFFLINE', goneLiveAt: new Date(), fallbackEnabled: true, ...airingNow },
    })

    // Not live, no rotation configured — was live before but plays nothing now.
    const recentArtist = await createTestArtist(prisma, {
      email: `${PREFIX}recent@example.com`,
      username: `${PREFIX}recent`,
      tier: 'ARTIST',
    })
    recentSlug = recentArtist.channel!.slug
    await prisma.channel.update({
      where: { id: recentArtist.channel!.id },
      data: { state: 'OFFLINE', goneLiveAt: new Date(), fallbackEnabled: false },
    })

    // Account deletion anonymizes the user but leaves the channel + rotation
    // config in place — must not surface in any tier.
    const deletedArtist = await createTestArtist(prisma, {
      email: `${PREFIX}deleted@example.com`,
      username: `${PREFIX}deleted`,
      tier: 'ARTIST',
    })
    deletedSlug = deletedArtist.channel!.slug
    await prisma.channel.update({
      where: { id: deletedArtist.channel!.id },
      data: { state: 'OFFLINE', goneLiveAt: new Date(), fallbackEnabled: true },
    })
    await prisma.user.update({
      where: { id: deletedArtist.id },
      data: { deletedAt: new Date() },
    })
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('sorts channels into live, replaying, and recent tiers correctly', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/channels' })
    expect(res.statusCode).toBe(200)
    const body = res.json() as {
      live: Array<{ slug: string; fallbackEnabled: boolean }>
      replaying: Array<{ slug: string; fallbackEnabled: boolean }>
      recent: Array<{ slug: string; fallbackEnabled: boolean }>
    }

    expect(body.live.some((c) => c.slug === liveSlug)).toBe(true)
    expect(body.replaying.some((c) => c.slug === liveSlug)).toBe(false)
    expect(body.recent.some((c) => c.slug === liveSlug)).toBe(false)

    expect(body.replaying.some((c) => c.slug === replayingSlug)).toBe(true)
    expect(body.live.some((c) => c.slug === replayingSlug)).toBe(false)
    expect(body.recent.some((c) => c.slug === replayingSlug)).toBe(false)
    expect(body.replaying.find((c) => c.slug === replayingSlug)?.fallbackEnabled).toBe(true)

    expect(body.recent.some((c) => c.slug === recentSlug)).toBe(true)
    expect(body.live.some((c) => c.slug === recentSlug)).toBe(false)
    expect(body.replaying.some((c) => c.slug === recentSlug)).toBe(false)
  })

  it('drops replays with no public sound or no track aired recently', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/channels' })
    expect(res.statusCode).toBe(200)
    const body = res.json() as {
      replaying: Array<{ slug: string; nowPlaying: unknown }>
    }

    expect(body.replaying.some((c) => c.slug === silentSlug)).toBe(false)
    expect(body.replaying.some((c) => c.slug === staleSlug)).toBe(false)
    expect(body.replaying.every((c) => c.nowPlaying !== null)).toBe(true)
  })

  it('drops OFFLINE fallback channels, which have no stream to play yet', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/channels' })
    expect(res.statusCode).toBe(200)
    const body = res.json() as {
      replaying: Array<{ slug: string; hlsUrl: string | null }>
      recent: Array<{ slug: string }>
    }

    expect(body.replaying.some((c) => c.slug === pendingSlug)).toBe(false)
    expect(body.replaying.some((c) => c.slug === emptySlug)).toBe(false)
    expect(body.recent.some((c) => c.slug === emptySlug)).toBe(false)
    expect(body.replaying.every((c) => c.hlsUrl !== null)).toBe(true)
  })

  it('excludes a deleted user’s channel from every tier', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/channels' })
    expect(res.statusCode).toBe(200)
    const body = res.json() as {
      live: Array<{ slug: string }>
      replaying: Array<{ slug: string }>
      recent: Array<{ slug: string }>
    }

    expect(body.live.some((c) => c.slug === deletedSlug)).toBe(false)
    expect(body.replaying.some((c) => c.slug === deletedSlug)).toBe(false)
    expect(body.recent.some((c) => c.slug === deletedSlug)).toBe(false)
  })
})
