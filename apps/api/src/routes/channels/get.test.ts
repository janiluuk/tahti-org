// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { buildApp } from '../../server.js'
import { prisma } from '@tahti/db'
import { hashPassword } from '../../lib/password.js'

const TEST_EMAIL_PREFIX = 'channel-get-test-'

describe('GET /api/channels/:slug', () => {
  let app: Awaited<ReturnType<typeof buildApp>>

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()

    await prisma.user.deleteMany({ where: { email: { startsWith: TEST_EMAIL_PREFIX } } })

    const passwordHash = await hashPassword('testpassword')
    await prisma.user.create({
      data: {
        email: `${TEST_EMAIL_PREFIX}user@example.com`,
        passwordHash,
        username: 'channel-get-testuser',
        displayName: 'Channel Get Test',
        emailVerifiedAt: new Date(),
        membership: { create: { status: 'ACTIVE', activatedAt: new Date() } },
        isMember: true,
        channel: {
          create: {
            slug: 'channel-get-testuser',
            liveSourceMount: '/live/channel-get-testuser',
            liveSourcePass: 'dummypass',
            liveSourcePassHash: 'dummy',
            rtmpStreamKey: 'dummyslug__dummykey',
            rtmpStreamKeyHash: 'dummy',
          },
        },
      },
    })
  })

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { startsWith: TEST_EMAIL_PREFIX } } })
    await app.close()
  })

  it('returns 404 for unknown slug', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/channels/does-not-exist-xyz',
    })
    expect(res.statusCode).toBe(404)
  })

  it('returns 200 with channel data for known slug', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/channels/channel-get-testuser',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.slug).toBe('channel-get-testuser')
    expect(body.publicPlays).toBe(0)
    expect(body.user.displayName).toBe('Channel Get Test')
    expect(body.user.username).toBe('channel-get-testuser')
    expect(body.user.isMember).toBe(true)
    expect(body.hlsUrl).toBeNull()
    // OFFLINE channels never attempt an Icecast signal check.
    expect(body.signalConnected).toBe(false)
    // Default channel header style — see ChannelDesigner's VIDEO_LOOP header
    // and its videoBackgroundUrl wiring (reused from Gallery & backdrop).
    expect(body.headerStyle).toBe('GRADIENT')
    expect(body.videoBackgroundUrl).toBeNull()
  })

  it('reflects VIDEO_LOOP header style and its video URL', async () => {
    await prisma.channel.update({
      where: { slug: 'channel-get-testuser' },
      data: { headerStyle: 'VIDEO_LOOP', videoBackgroundUrl: 'https://cdn.example.com/loop.mp4' },
    })

    const res = await app.inject({
      method: 'GET',
      url: '/api/channels/channel-get-testuser',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.headerStyle).toBe('VIDEO_LOOP')
    expect(body.videoBackgroundUrl).toBe('https://cdn.example.com/loop.mp4')

    await prisma.channel.update({
      where: { slug: 'channel-get-testuser' },
      data: { headerStyle: 'GRADIENT', videoBackgroundUrl: null },
    })
  })

  it('returns the top bar text the artist set in the Channel Designer', async () => {
    await prisma.channel.update({
      where: { slug: 'channel-get-testuser' },
      data: { topBarText: 'New album out Friday' },
    })

    const res = await app.inject({ method: 'GET', url: '/api/channels/channel-get-testuser' })
    expect(res.statusCode).toBe(200)
    expect(res.json().topBarText).toBe('New album out Friday')

    await prisma.channel.update({
      where: { slug: 'channel-get-testuser' },
      data: { topBarText: null },
    })
  })

  it('returns ISO nextBroadcastAt when schedule is set', async () => {
    const at = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
    await prisma.channel.update({
      where: { slug: 'channel-get-testuser' },
      data: { nextBroadcastAt: at, nextBroadcastNote: 'Thursday 20:00 UTC' },
    })

    const res = await app.inject({
      method: 'GET',
      url: '/api/channels/channel-get-testuser',
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().nextBroadcastAt).toBe(at.toISOString())
    expect(res.json().nextBroadcastNote).toBe('Thursday 20:00 UTC')

    await prisma.channel.update({
      where: { slug: 'channel-get-testuser' },
      data: { nextBroadcastAt: null, nextBroadcastNote: null },
    })
  })

  it('hides a long-overdue nextBroadcastAt on the public channel', async () => {
    await prisma.channel.update({
      where: { slug: 'channel-get-testuser' },
      data: {
        nextBroadcastAt: new Date('2020-01-01T20:00:00.000Z'),
        nextBroadcastNote: 'Ancient show',
      },
    })

    const res = await app.inject({
      method: 'GET',
      url: '/api/channels/channel-get-testuser',
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().nextBroadcastAt).toBeNull()

    await prisma.channel.update({
      where: { slug: 'channel-get-testuser' },
      data: { nextBroadcastAt: null, nextBroadcastNote: null },
    })
  })

  it('includes the ABR master HLS URL when LIVE, regardless of tier', async () => {
    // FLAC-in-MPEGTS has no MediaSource Extensions support in mainstream browsers —
    // see apps/api/src/lib/stream-quality.ts. Every tier gets the working MP3 variant.
    await prisma.user.update({
      where: { username: 'channel-get-testuser' },
      data: { tier: 'ARTIST' },
    })
    await prisma.channel.update({
      where: { slug: 'channel-get-testuser' },
      data: { state: 'LIVE' },
    })

    const res = await app.inject({
      method: 'GET',
      url: '/api/channels/channel-get-testuser',
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().hlsUrl).toContain('master.m3u8')
    // state: 'LIVE' alone doesn't mean a human is broadcasting -- the 24/7
    // fallback rotation sets it too (channel-fallback-reconciler.ts).
    // signalConnected reflects the real Icecast mount status; no mount is
    // actually running in this test, so it resolves false without throwing.
    expect(res.json().signalConnected).toBe(false)

    await prisma.channel.update({
      where: { slug: 'channel-get-testuser' },
      data: { state: 'OFFLINE' },
    })
    await prisma.user.update({
      where: { username: 'channel-get-testuser' },
      data: { tier: 'FREE' },
    })
  })

  it('nowPlaying is null when the poller has never synced', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/channels/channel-get-testuser',
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().nowPlaying).toBeNull()
  })

  it('exposes a fresh nowPlaying sync as a shaped object, not raw fields', async () => {
    const syncedAt = new Date()
    await prisma.channel.update({
      where: { slug: 'channel-get-testuser' },
      data: {
        nowPlayingTitle: 'Monster Parade',
        nowPlayingSoundId: 'sound-monster-parade',
        nowPlayingArtistName: 'Tahti Selects',
        nowPlayingArtworkUrl: 'https://cdn.tahti.live/tahti/sound/x/banner.jpg',
        nowPlayingUpdatedAt: syncedAt,
      },
    })

    const res = await app.inject({
      method: 'GET',
      url: '/api/channels/channel-get-testuser',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.nowPlaying).toEqual({
      soundId: 'sound-monster-parade',
      title: 'Monster Parade',
      artistName: 'Tahti Selects',
      artistUsername: null,
      artworkUrl: 'https://cdn.tahti.live/tahti/sound/x/banner.jpg',
      // Remaining-time support for the Channel Controls panel — durationSec is
      // whatever nowPlayingDurationSec last synced to (unset here, so null),
      // startedAt mirrors nowPlayingUpdatedAt.
      durationSec: null,
      startedAt: syncedAt.toISOString(),
    })
    expect(body.nowPlayingTitle).toBeUndefined()
    expect(body.nowPlayingArtistName).toBeUndefined()
    expect(body.nowPlayingArtworkUrl).toBeUndefined()
    expect(body.nowPlayingUpdatedAt).toBeUndefined()

    await prisma.channel.update({
      where: { slug: 'channel-get-testuser' },
      data: {
        nowPlayingTitle: null,
        nowPlayingSoundId: null,
        nowPlayingArtistName: null,
        nowPlayingArtworkUrl: null,
        nowPlayingUpdatedAt: null,
      },
    })
  })

  it('nowPlaying is null once the sync goes stale', async () => {
    await prisma.channel.update({
      where: { slug: 'channel-get-testuser' },
      data: {
        nowPlayingTitle: 'Old Track',
        nowPlayingArtistName: 'Tahti Selects',
        nowPlayingUpdatedAt: new Date(Date.now() - 10 * 60 * 1000),
      },
    })

    const res = await app.inject({
      method: 'GET',
      url: '/api/channels/channel-get-testuser',
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().nowPlaying).toBeNull()

    await prisma.channel.update({
      where: { slug: 'channel-get-testuser' },
      data: { nowPlayingTitle: null, nowPlayingArtistName: null, nowPlayingUpdatedAt: null },
    })
  })
})
