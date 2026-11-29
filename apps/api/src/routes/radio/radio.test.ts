// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { prisma } from '@tahti/db'
import { RADIO_SLOT_PUBLIC_MAX_RANGE_DAYS, TAHTI_RADIO_SLUG } from '@tahti/shared'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createReadySound,
  createTestArtist,
} from '../../test/helpers.js'

const PREFIX = 'radio-rotation-test-'

describe('M16 — Tahti Radio now-playing', () => {
  let app: Awaited<ReturnType<typeof buildApp>>

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('reports offline when no RadioSlotBooking covers the current time', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/radio' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ live: false, channel: null })
  })

  it('reports live with the booked artist during their RadioSlotBooking window', async () => {
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}onair@example.com`,
      username: `${PREFIX}onair`,
      displayName: 'On Air',
    })
    const now = new Date()
    await prisma.radioSlotBooking.create({
      data: {
        channelId: artist.channel!.id,
        startAt: new Date(now.getTime() - 5 * 60 * 1000),
        endAt: new Date(now.getTime() + 5 * 60 * 1000),
      },
    })

    const res = await app.inject({ method: 'GET', url: '/api/v1/radio' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({
      live: true,
      channel: { slug: artist.channel!.slug, artistName: 'On Air' },
    })
  })

  it('returns an empty rotation when Tahti Radio has no channel yet', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/radio/rotation' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual([])
  })
})

describe('STREAM-011 — Tahti Radio rotation preview', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let radioChannelId: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()

    await cleanupUsersByEmailPrefix(prisma, PREFIX)

    // Other test files (journey specs) also seed a TAHTI_RADIO_SLUG fixture via
    // createTahtiRadioChannel() and leave it in place as a long-lived shared
    // fixture — clean up any leftover before claiming the username ourselves.
    const staleRadio = await prisma.user.findUnique({ where: { username: TAHTI_RADIO_SLUG } })
    if (staleRadio) {
      const emailPrefix = staleRadio.email.slice(0, staleRadio.email.indexOf('@') + 1)
      await cleanupUsersByEmailPrefix(prisma, emailPrefix)
    }

    const radioArtist = await createTestArtist(prisma, {
      email: `${PREFIX}radio@example.com`,
      username: TAHTI_RADIO_SLUG,
      displayName: 'Tahti Radio',
    })
    radioChannelId = radioArtist.channel!.id

    const trackArtist = await createTestArtist(prisma, {
      email: `${PREFIX}track-artist@example.com`,
      username: `${PREFIX}track-artist`,
      displayName: 'Rotation Test Artist',
    })

    const first = await prisma.sound.create({
      data: {
        channelId: trackArtist.channel!.id,
        title: 'Rotation Track One',
        status: 'READY',
        isPublic: true,
      },
    })
    const second = await prisma.sound.create({
      data: {
        channelId: trackArtist.channel!.id,
        title: 'Rotation Track Two',
        status: 'READY',
        isPublic: true,
      },
    })

    await prisma.curatedRotationItem.create({
      data: {
        channelId: radioChannelId,
        soundId: second.id,
        position: 1,
        addedById: radioArtist.id,
      },
    })
    await prisma.curatedRotationItem.create({
      data: {
        channelId: radioChannelId,
        soundId: first.id,
        position: 0,
        addedById: radioArtist.id,
      },
    })
  })

  afterAll(async () => {
    await app.close()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
  })

  it('returns the curated rotation in admin-set position order', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/radio/rotation' })
    expect(res.statusCode).toBe(200)
    const body = res.json() as Array<{ title: string; artistName: string; artistUsername: string }>
    expect(body.map((b) => b.title)).toEqual(['Rotation Track One', 'Rotation Track Two'])
    expect(body.every((b) => b.artistName === 'Rotation Test Artist')).toBe(true)
    expect(body.every((b) => b.artistUsername === `${PREFIX}track-artist`)).toBe(true)
  })
})

describe('public live-artist slot calendar', () => {
  const PREFIX2 = 'radio-slots-test-'
  let app: Awaited<ReturnType<typeof buildApp>>
  let channelId: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX2)

    const artist = await createTestArtist(prisma, {
      email: `${PREFIX2}artist@example.com`,
      username: `${PREFIX2}artist`,
      displayName: 'Slot Test Artist',
    })
    channelId = artist.channel!.id
  })

  afterAll(async () => {
    await app.close()
    await cleanupUsersByEmailPrefix(prisma, PREFIX2)
  })

  it('rejects a query without from/to', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/radio/slots' })
    expect(res.statusCode).toBe(400)
  })

  it('rejects a range wider than the public calendar serves', async () => {
    const from = new Date('2026-01-01T00:00:00.000Z')
    const to = new Date(from.getTime() + (RADIO_SLOT_PUBLIC_MAX_RANGE_DAYS + 1) * 24 * 3600_000)
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/radio/slots?from=${from.toISOString()}&to=${to.toISOString()}`,
    })
    expect(res.statusCode).toBe(400)
  })

  it('serves a range of exactly the public maximum', async () => {
    const from = new Date('2026-01-01T00:00:00.000Z')
    const to = new Date(from.getTime() + RADIO_SLOT_PUBLIC_MAX_RANGE_DAYS * 24 * 3600_000)
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/radio/slots?from=${from.toISOString()}&to=${to.toISOString()}`,
    })
    expect(res.statusCode).toBe(200)
  })

  it('lists a booked slot with public artist info, no auth required', async () => {
    const startAt = new Date()
    startAt.setUTCMinutes(0, 0, 0)
    startAt.setUTCDate(startAt.getUTCDate() + 1)
    const endAt = new Date(startAt.getTime() + 60 * 60 * 1000)

    await prisma.radioSlotBooking.create({
      data: { channelId, startAt, endAt, note: 'Test live set' },
    })

    const from = new Date(startAt.getTime() - 3600_000).toISOString()
    const to = new Date(endAt.getTime() + 3600_000).toISOString()
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/radio/slots?from=${from}&to=${to}`,
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as Array<{
      note: string | null
      artist: { displayName: string; username: string; channelSlug: string | null }
    }>
    expect(body).toHaveLength(1)
    expect(body[0]?.note).toBe('Test live set')
    expect(body[0]?.artist.displayName).toBe('Slot Test Artist')
    expect(body[0]?.artist.username).toBe(`${PREFIX2}artist`)
    expect(body[0]?.artist.channelSlug).toBe(`${PREFIX2}artist`)
  })

  it('leaves out slots, now-playing and show pages of deleted or suspended artists', async () => {
    const suspended = await createTestArtist(prisma, {
      email: `${PREFIX2}suspended@example.com`,
      username: `${PREFIX2}suspended`,
    })
    const deleted = await createTestArtist(prisma, {
      email: `${PREFIX2}deleted@example.com`,
      username: `${PREFIX2}deleted`,
    })
    await prisma.user.update({ where: { id: suspended.id }, data: { suspendedAt: new Date() } })
    await prisma.user.update({
      where: { id: deleted.id },
      data: { deletedAt: new Date(), displayName: 'Deleted user' },
    })

    const startAt = new Date()
    startAt.setUTCMinutes(0, 0, 0)
    startAt.setUTCDate(startAt.getUTCDate() + 3)
    const endAt = new Date(startAt.getTime() + 60 * 60 * 1000)
    const now = Date.now()
    await prisma.radioSlotBooking.createMany({
      data: [
        { channelId: suspended.channel!.id, startAt, endAt },
        {
          channelId: deleted.channel!.id,
          startAt: new Date(now - 5 * 60 * 1000),
          endAt: new Date(now + 5 * 60 * 1000),
        },
      ],
    })

    const from = new Date(now - 3600_000).toISOString()
    const to = new Date(endAt.getTime() + 3600_000).toISOString()
    const slots = await app.inject({
      method: 'GET',
      url: `/api/v1/radio/slots?from=${from}&to=${to}`,
    })
    expect(slots.statusCode).toBe(200)
    const slugs = (slots.json() as Array<{ artist: { channelSlug: string } }>).map(
      (s) => s.artist.channelSlug,
    )
    expect(slugs).not.toContain(`${PREFIX2}suspended`)
    expect(slugs).not.toContain(`${PREFIX2}deleted`)

    const nowPlaying = await app.inject({ method: 'GET', url: '/api/v1/radio' })
    expect(nowPlaying.json()).toEqual({ live: false, channel: null })

    for (const slug of [`${PREFIX2}suspended`, `${PREFIX2}deleted`]) {
      const show = await app.inject({ method: 'GET', url: `/api/v1/radio/show/${slug}` })
      expect(show.statusCode).toBe(404)
    }
  })
})

describe('radio show detail — past episode recording linkage', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  const PREFIX3 = 'radio-show-test-'

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX3)
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX3)
    await app.close()
  })

  it('links a past episode to its published recording, and leaves an unpublished one bare', async () => {
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX3}artist@example.com`,
      username: `${PREFIX3}artist`,
      displayName: 'Show Test Artist',
    })
    const now = new Date()

    const publishedItem = await createReadySound(prisma, artist.channel!.id, 'Published set')
    const airedBooking = await prisma.radioSlotBooking.create({
      data: {
        channelId: artist.channel!.id,
        startAt: new Date(now.getTime() - 2 * 60 * 60 * 1000),
        endAt: new Date(now.getTime() - 60 * 60 * 1000),
      },
    })
    await prisma.broadcast.create({
      data: {
        channelId: artist.channel!.id,
        source: 'RTMP',
        radioSlotBookingId: airedBooking.id,
        soundId: publishedItem.id,
        wentLiveAt: airedBooking.startAt,
        endedAt: airedBooking.endAt,
      },
    })

    // A second past slot the artist never actually aired — no Broadcast row
    // at all, so it should come back with recording: null too.
    await prisma.radioSlotBooking.create({
      data: {
        channelId: artist.channel!.id,
        startAt: new Date(now.getTime() - 26 * 60 * 60 * 1000),
        endAt: new Date(now.getTime() - 25 * 60 * 60 * 1000),
      },
    })

    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/radio/show/${artist.channel!.slug}`,
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as {
      pastEpisodes: Array<{
        id: string
        recording: { soundId: string; title: string; channelItemUrl: string } | null
      }>
    }
    expect(body.pastEpisodes).toHaveLength(2)

    const aired = body.pastEpisodes.find((ep) => ep.id === airedBooking.id)
    expect(aired?.recording).toEqual({
      soundId: publishedItem.id,
      title: 'Published set',
      channelItemUrl: expect.stringContaining(`sound-item-${publishedItem.id}`),
    })

    const noShow = body.pastEpisodes.find((ep) => ep.id !== airedBooking.id)
    expect(noShow?.recording).toBeNull()
  })

  it("doesn't link to a recording the artist hasn't made public", async () => {
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX3}private@example.com`,
      username: `${PREFIX3}private`,
      displayName: 'Private Recording Artist',
    })
    const now = new Date()

    const privateItem = await createReadySound(prisma, artist.channel!.id, 'Private set')
    await prisma.sound.update({ where: { id: privateItem.id }, data: { isPublic: false } })
    const booking = await prisma.radioSlotBooking.create({
      data: {
        channelId: artist.channel!.id,
        startAt: new Date(now.getTime() - 2 * 60 * 60 * 1000),
        endAt: new Date(now.getTime() - 60 * 60 * 1000),
      },
    })
    await prisma.broadcast.create({
      data: {
        channelId: artist.channel!.id,
        source: 'RTMP',
        radioSlotBookingId: booking.id,
        soundId: privateItem.id,
        wentLiveAt: booking.startAt,
        endedAt: booking.endAt,
      },
    })

    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/radio/show/${artist.channel!.slug}`,
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { pastEpisodes: Array<{ recording: unknown }> }
    expect(body.pastEpisodes).toHaveLength(1)
    expect(body.pastEpisodes[0]?.recording).toBeNull()
  })

  it('names each aired episode from its broadcast, but not a fan-only one', async () => {
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX3}details@example.com`,
      username: `${PREFIX3}details`,
      displayName: 'Episode Details Artist',
    })
    const now = new Date()
    const hour = 60 * 60 * 1000

    const publicBooking = await prisma.radioSlotBooking.create({
      data: {
        channelId: artist.channel!.id,
        startAt: new Date(now.getTime() - 2 * hour),
        endAt: new Date(now.getTime() - hour),
      },
    })
    // A preview session that never went live must not win over the aired one.
    await prisma.broadcast.create({
      data: {
        channelId: artist.channel!.id,
        source: 'RTMP',
        radioSlotBookingId: publicBooking.id,
        title: 'Soundcheck',
        startedAt: new Date(publicBooking.startAt.getTime() + 30 * 60 * 1000),
      },
    })
    await prisma.broadcast.create({
      data: {
        channelId: artist.channel!.id,
        source: 'RTMP',
        radioSlotBookingId: publicBooking.id,
        title: 'Deep Forest #3',
        description: 'Two hours of slow techno.',
        artworkUrl: 'https://cdn.example.com/deep-forest-3.jpg',
        startedAt: publicBooking.startAt,
        wentLiveAt: publicBooking.startAt,
        endedAt: publicBooking.endAt,
      },
    })

    const fanOnlyBooking = await prisma.radioSlotBooking.create({
      data: {
        channelId: artist.channel!.id,
        startAt: new Date(now.getTime() - 26 * hour),
        endAt: new Date(now.getTime() - 25 * hour),
      },
    })
    await prisma.broadcast.create({
      data: {
        channelId: artist.channel!.id,
        source: 'RTMP',
        radioSlotBookingId: fanOnlyBooking.id,
        title: 'Members only',
        description: 'Secret set.',
        artworkUrl: 'https://cdn.example.com/secret.jpg',
        visibility: 'FAN_ONLY',
        wentLiveAt: fanOnlyBooking.startAt,
        endedAt: fanOnlyBooking.endAt,
      },
    })

    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/radio/show/${artist.channel!.slug}`,
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as {
      pastEpisodes: Array<{
        id: string
        title: string | null
        description: string | null
        coverUrl: string | null
      }>
    }

    const aired = body.pastEpisodes.find((ep) => ep.id === publicBooking.id)
    expect(aired).toMatchObject({
      title: 'Deep Forest #3',
      description: 'Two hours of slow techno.',
      coverUrl: 'https://cdn.example.com/deep-forest-3.jpg',
    })

    const fanOnly = body.pastEpisodes.find((ep) => ep.id === fanOnlyBooking.id)
    expect(fanOnly).toMatchObject({ title: null, description: null, coverUrl: null })
  })
})

describe('radio show now-playing and upcoming', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  const PREFIX4 = 'radio-show-live-test-'

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX4)
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX4)
    await app.close()
  })

  it('404s both endpoints for an unknown channel slug', async () => {
    const nowPlayingRes = await app.inject({
      method: 'GET',
      url: '/api/v1/radio/show/no-such-channel/now-playing',
    })
    expect(nowPlayingRes.statusCode).toBe(404)

    const upcomingRes = await app.inject({
      method: 'GET',
      url: '/api/v1/radio/show/no-such-channel/upcoming',
    })
    expect(upcomingRes.statusCode).toBe(404)
  })

  it('reports no track and an empty queue for a channel with no rotation data yet', async () => {
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX4}quiet@example.com`,
      username: `${PREFIX4}quiet`,
      displayName: 'Quiet Channel',
    })

    const nowPlayingRes = await app.inject({
      method: 'GET',
      url: `/api/v1/radio/show/${artist.channel!.slug}/now-playing`,
    })
    expect(nowPlayingRes.statusCode).toBe(200)
    expect(nowPlayingRes.json()).toEqual({ track: null })

    const upcomingRes = await app.inject({
      method: 'GET',
      url: `/api/v1/radio/show/${artist.channel!.slug}/upcoming`,
    })
    expect(upcomingRes.statusCode).toBe(200)
    expect(upcomingRes.json()).toEqual([])
  })

  it('returns the fresh now-playing track, and null once it goes stale', async () => {
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX4}live@example.com`,
      username: `${PREFIX4}live`,
      displayName: 'Live Channel',
    })
    await prisma.channel.update({
      where: { id: artist.channel!.id },
      data: {
        nowPlayingTitle: 'Currently Spinning',
        nowPlayingArtistName: 'Live Channel',
        nowPlayingArtistUsername: null,
        nowPlayingArtworkUrl: null,
        nowPlayingDurationSec: 180,
        nowPlayingUpdatedAt: new Date(),
      },
    })

    const freshRes = await app.inject({
      method: 'GET',
      url: `/api/v1/radio/show/${artist.channel!.slug}/now-playing`,
    })
    expect(freshRes.statusCode).toBe(200)
    expect(freshRes.json()).toEqual({
      track: {
        title: 'Currently Spinning',
        artistName: 'Live Channel',
        artistUsername: null,
        artworkUrl: null,
        durationSec: 180,
        soundId: null,
        startedAt: expect.any(String),
      },
    })

    // Older than the 2-minute staleness window used by the main channel
    // payload (apps/api/src/routes/channels/get.ts) — same convention here.
    await prisma.channel.update({
      where: { id: artist.channel!.id },
      data: { nowPlayingUpdatedAt: new Date(Date.now() - 5 * 60 * 1000) },
    })

    const staleRes = await app.inject({
      method: 'GET',
      url: `/api/v1/radio/show/${artist.channel!.slug}/now-playing`,
    })
    expect(staleRes.statusCode).toBe(200)
    expect(staleRes.json()).toEqual({ track: null })
  })

  it('returns the upcoming queue starting after the current track, wrapping around', async () => {
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX4}queue@example.com`,
      username: `${PREFIX4}queue`,
      displayName: 'Queue Channel',
    })
    const channelId = artist.channel!.id

    const first = await createReadySound(prisma, channelId, 'Queue Track One')
    const second = await createReadySound(prisma, channelId, 'Queue Track Two')
    const third = await createReadySound(prisma, channelId, 'Queue Track Three')

    await prisma.curatedRotationItem.create({
      data: { channelId, soundId: first.id, position: 0, addedById: artist.id },
    })
    await prisma.curatedRotationItem.create({
      data: { channelId, soundId: second.id, position: 1, addedById: artist.id },
    })
    await prisma.curatedRotationItem.create({
      data: { channelId, soundId: third.id, position: 2, addedById: artist.id },
    })
    await prisma.channel.update({
      where: { id: channelId },
      data: { nowPlayingTitle: 'Queue Track Two', nowPlayingUpdatedAt: new Date() },
    })

    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/radio/show/${artist.channel!.slug}/upcoming`,
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as Array<{ title: string }>
    expect(body.map((b) => b.title)).toEqual(['Queue Track Three', 'Queue Track One'])
  })
})
