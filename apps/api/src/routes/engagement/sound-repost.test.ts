// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const PREFIX = 'sound-repost-'

describe('Sound reposts', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let artistId: string
  let artistSlug: string
  let artistCookie: string
  let fanId: string
  let fanCookie: string
  let secondFanId: string
  let secondFanCookie: string
  let strangerSlug: string
  let strangerSoundId: string
  let counter = 0

  const makeSound = (
    channelId: string,
    data: { status?: 'READY' | 'PROCESSING'; isPublic?: boolean } = {},
  ) => {
    counter += 1
    return prisma.sound.create({
      data: {
        channelId,
        title: `${PREFIX}track-${counter}`,
        status: data.status ?? 'READY',
        isPublic: data.isPublic ?? true,
      },
    })
  }

  const url = (slug: string, soundId: string, segment: 'sounds' | 'archive' = 'sounds') =>
    `/api/v1/c/${slug}/${segment}/${soundId}/repost`

  const call = (
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    cookie: string | null = fanCookie,
  ) => app.inject({ method, url: path, ...(cookie ? { headers: { cookie } } : {}) })

  const reposts = (soundId: string) => prisma.soundRepost.findMany({ where: { soundId } })

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const make = (tag: string) =>
      createTestArtist(prisma, {
        email: `${PREFIX}${tag}@example.com`,
        username: `${PREFIX}${tag}`,
      })
    const artist = await make('artist')
    const fan = await make('fan')
    const secondFan = await make('fan2')
    const stranger = await make('stranger')
    artistId = artist.id
    artistSlug = artist.channel!.slug
    fanId = fan.id
    secondFanId = secondFan.id
    strangerSlug = stranger.channel!.slug
    strangerSoundId = (await makeSound(stranger.channel!.id)).id
    artistCookie = await sessionCookieFor(prisma, artist.id)
    fanCookie = await sessionCookieFor(prisma, fan.id)
    secondFanCookie = await sessionCookieFor(prisma, secondFan.id)
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  const artistChannelId = async () =>
    (await prisma.channel.findUniqueOrThrow({ where: { slug: artistSlug } })).id

  it('requires a signed-in user to repost or remove a repost', async () => {
    const sound = await makeSound(await artistChannelId())
    const post = await call('POST', url(artistSlug, sound.id), null)
    expect(post.statusCode).toBe(401)
    const del = await call('DELETE', url(artistSlug, sound.id), null)
    expect(del.statusCode).toBe(401)
    expect(await reposts(sound.id)).toHaveLength(0)
  })

  it('reposts a public track once, counts it and tells the artist', async () => {
    const sound = await makeSound(await artistChannelId())
    const first = await call('POST', url(artistSlug, sound.id))
    expect(first.statusCode).toBe(200)
    expect(first.json()).toEqual({ reposted: true, repostCount: 1 })

    const again = await call('POST', url(artistSlug, sound.id))
    expect(again.statusCode).toBe(200)
    expect(again.json()).toEqual({ reposted: true, repostCount: 1 })

    const second = await call('POST', url(artistSlug, sound.id), secondFanCookie)
    expect(second.json()).toEqual({ reposted: true, repostCount: 2 })

    const rows = await reposts(sound.id)
    expect(rows.map((r) => r.userId).sort()).toEqual([fanId, secondFanId].sort())

    const notices = await prisma.notification.findMany({
      where: { userId: artistId, type: 'NEW_REPOST', url: `/t/${sound.id}` },
    })
    expect(notices.map((n) => n.actorUserId).sort()).toEqual([fanId, secondFanId].sort())
  })

  it('does not notify again for a repeat repost, nor for reposting your own track', async () => {
    const sound = await makeSound(await artistChannelId())
    await call('POST', url(artistSlug, sound.id))
    await call('DELETE', url(artistSlug, sound.id))
    await call('POST', url(artistSlug, sound.id))
    expect(
      await prisma.notification.count({
        where: { userId: artistId, type: 'NEW_REPOST', url: `/t/${sound.id}` },
      }),
    ).toBe(1)

    const own = await call('POST', url(artistSlug, sound.id), artistCookie)
    expect(own.statusCode).toBe(200)
    expect(own.json().reposted).toBe(true)
    expect(
      await prisma.notification.count({
        where: { userId: artistId, type: 'NEW_REPOST', url: `/t/${sound.id}` },
      }),
    ).toBe(1)
  })

  it('still answers on the legacy archive path', async () => {
    const sound = await makeSound(await artistChannelId())
    const post = await call('POST', url(artistSlug, sound.id, 'archive'))
    expect(post.statusCode).toBe(200)
    expect(post.json()).toEqual({ reposted: true, repostCount: 1 })
    const get = await call('GET', url(artistSlug, sound.id, 'sounds'))
    expect(get.json()).toEqual({ reposted: true, repostCount: 1 })
    const del = await call('DELETE', url(artistSlug, sound.id, 'archive'))
    expect(del.json()).toEqual({ reposted: false, repostCount: 0 })
  })

  it('treats private, unfinished, unknown and mismatched tracks as missing', async () => {
    const channelId = await artistChannelId()
    const priv = await makeSound(channelId, { isPublic: false })
    const processing = await makeSound(channelId, { status: 'PROCESSING' })
    const cases = [
      url(artistSlug, priv.id),
      url(artistSlug, processing.id),
      url(artistSlug, 'ghost-sound'),
      url('no-such-channel', priv.id),
      url(strangerSlug, (await makeSound(channelId)).id),
    ]
    for (const path of cases) {
      const res = await call('POST', path)
      expect(res.statusCode, path).toBe(404)
      expect(res.json().error).toBe('Sound item not found')
    }
    expect(await reposts(priv.id)).toHaveLength(0)
    expect(await reposts(processing.id)).toHaveLength(0)
  })

  it('refuses reposts of a track whose artist is suspended or deleted', async () => {
    const stranger = await prisma.channel.findUniqueOrThrow({ where: { slug: strangerSlug } })
    const sound = await makeSound(stranger.id)
    await prisma.user.update({ where: { id: stranger.userId }, data: { suspendedAt: new Date() } })
    const suspended = await call('POST', url(strangerSlug, sound.id))
    expect(suspended.statusCode).toBe(404)
    await prisma.user.update({
      where: { id: stranger.userId },
      data: { suspendedAt: null, deletedAt: new Date() },
    })
    const deleted = await call('POST', url(strangerSlug, sound.id))
    expect(deleted.statusCode).toBe(404)
    await prisma.user.update({ where: { id: stranger.userId }, data: { deletedAt: null } })
    expect(await reposts(sound.id)).toHaveLength(0)
    const ok = await call('POST', url(strangerSlug, sound.id))
    expect(ok.statusCode).toBe(200)
  })

  it('answers like a missing track when either side has blocked the other', async () => {
    const sound = await makeSound(await artistChannelId())
    await prisma.userBlock.create({ data: { blockerUserId: artistId, blockedUserId: fanId } })
    const blockedFan = await call('POST', url(artistSlug, sound.id))
    expect(blockedFan.statusCode).toBe(404)
    expect(await reposts(sound.id)).toHaveLength(0)
    await prisma.userBlock.deleteMany({ where: { blockerUserId: artistId } })

    await prisma.userBlock.create({ data: { blockerUserId: secondFanId, blockedUserId: artistId } })
    const blockedArtist = await call('POST', url(artistSlug, sound.id), secondFanCookie)
    expect(blockedArtist.statusCode).toBe(404)
    expect(await reposts(sound.id)).toHaveLength(0)
    await prisma.userBlock.deleteMany({ where: { blockerUserId: secondFanId } })

    const unblocked = await call('POST', url(artistSlug, sound.id))
    expect(unblocked.statusCode).toBe(200)
  })

  it('removes only my own repost', async () => {
    const sound = await makeSound(await artistChannelId())
    await call('POST', url(artistSlug, sound.id))
    await call('POST', url(artistSlug, sound.id), secondFanCookie)

    const del = await call('DELETE', url(artistSlug, sound.id))
    expect(del.statusCode).toBe(200)
    expect(del.json()).toEqual({ reposted: false, repostCount: 1 })
    expect((await reposts(sound.id)).map((r) => r.userId)).toEqual([secondFanId])

    const twice = await call('DELETE', url(artistSlug, sound.id))
    expect(twice.statusCode).toBe(200)
    expect(twice.json()).toEqual({ reposted: false, repostCount: 1 })
    expect(await reposts(sound.id)).toHaveLength(1)
  })

  it('404s a removal for an unknown track or the wrong channel', async () => {
    const mine = await makeSound(await artistChannelId())
    expect((await call('DELETE', url(artistSlug, 'ghost-sound'))).statusCode).toBe(404)
    expect((await call('DELETE', url(strangerSlug, mine.id))).statusCode).toBe(404)
    expect((await call('DELETE', url(artistSlug, strangerSoundId))).statusCode).toBe(404)
  })

  it('shows the public count to everyone and my own state when signed in', async () => {
    const sound = await makeSound(await artistChannelId())
    await call('POST', url(artistSlug, sound.id))

    const anonymous = await call('GET', url(artistSlug, sound.id), null)
    expect(anonymous.statusCode).toBe(200)
    expect(anonymous.json()).toEqual({ reposted: false, repostCount: 1 })
    const mine = await call('GET', url(artistSlug, sound.id))
    expect(mine.json()).toEqual({ reposted: true, repostCount: 1 })
    const other = await call('GET', url(artistSlug, sound.id), secondFanCookie)
    expect(other.json()).toEqual({ reposted: false, repostCount: 1 })
  })

  it('hides the count of a private or unfinished track from everyone but its artist', async () => {
    const channelId = await artistChannelId()
    const priv = await makeSound(channelId, { isPublic: false })
    const processing = await makeSound(channelId, { status: 'PROCESSING' })
    await prisma.soundRepost.createMany({
      data: [
        { userId: fanId, soundId: priv.id },
        { userId: fanId, soundId: processing.id },
      ],
    })

    for (const sound of [priv, processing]) {
      const anonymous = await call('GET', url(artistSlug, sound.id), null)
      expect(anonymous.statusCode).toBe(404)
      const stranger = await call('GET', url(artistSlug, sound.id), secondFanCookie)
      expect(stranger.statusCode).toBe(404)
      const owner = await call('GET', url(artistSlug, sound.id), artistCookie)
      expect(owner.statusCode).toBe(200)
      expect(owner.json()).toEqual({ reposted: false, repostCount: 1 })
    }

    const wrongChannel = await call('GET', url(strangerSlug, priv.id), artistCookie)
    expect(wrongChannel.statusCode).toBe(404)
    const unknown = await call('GET', url(artistSlug, 'ghost-sound'), null)
    expect(unknown.statusCode).toBe(404)
  })
})
