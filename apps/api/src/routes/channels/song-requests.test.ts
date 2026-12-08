// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createReadySound,
  createTahtiRadioChannel,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const PREFIX = 'song-requests-'

describe('Song requests and the AI DJ opt-out', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let listener: string
  let artistCookie: string
  let stationId: string
  let trackId: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const radio = await createTahtiRadioChannel(prisma)
    stationId = radio.channel!.id
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: `${PREFIX}artist`,
      displayName: 'Harbour',
    })
    trackId = (await createReadySound(prisma, artist.channel!.id, 'Harbour - 02 - Lights')).id
    await prisma.curatedRotationItem.create({
      data: { channelId: stationId, soundId: trackId, position: 0, addedById: radio.id },
    })
    const fan = await createTestArtist(prisma, {
      email: `${PREFIX}fan@example.com`,
      username: `${PREFIX}fan`,
      displayName: 'Mira',
    })
    listener = await sessionCookieFor(prisma, fan.id)
    artistCookie = await sessionCookieFor(prisma, artist.id)
  })

  beforeEach(async () => {
    await prisma.songRequest.deleteMany({ where: { channelId: stationId } })
    await prisma.channel.updateMany({
      where: { slug: `${PREFIX}artist` },
      data: { aiDjOptOut: false },
    })
    await prisma.aiDjSettings.upsert({
      where: { id: 'global' },
      create: { id: 'global', enabled: true, requestsOpen: true, stationSlugs: ['tahti-radio'] },
      update: { enabled: true, requestsOpen: true, stationSlugs: ['tahti-radio'] },
    })
  })

  afterAll(async () => {
    await prisma.songRequest.deleteMany({ where: { channelId: stationId } })
    await prisma.aiDjSettings.deleteMany({ where: { id: 'global' } })
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  const library = async (q?: string) =>
    (
      await app.inject({
        method: 'GET',
        url: `/api/channels/tahti-radio/request-library${q ? `?q=${q}` : ''}`,
      })
    ).json()

  const requestTrack = () =>
    app.inject({
      method: 'POST',
      url: '/api/channels/tahti-radio/song-requests',
      headers: { cookie: listener },
      payload: { soundId: trackId, message: 'For the night shift' },
    })

  it('lists the station library with clean titles and lets a listener request one track', async () => {
    const lib = await library('light')
    expect(lib.requestsOpen).toBe(true)
    expect(lib.tracks).toEqual([
      expect.objectContaining({ id: trackId, title: 'Lights', artistName: 'Harbour' }),
    ])

    const first = await requestTrack()
    expect(first.statusCode).toBe(201)
    expect(first.json()).toMatchObject({ requesterName: 'Mira', status: 'PENDING' })

    const again = await requestTrack()
    expect(again.statusCode).toBe(409)

    const mine = await app.inject({
      method: 'GET',
      url: '/api/me/song-requests',
      headers: { cookie: listener },
    })
    expect(mine.json().requests).toHaveLength(1)
  })

  it('refuses requests while they are closed', async () => {
    await prisma.aiDjSettings.update({ where: { id: 'global' }, data: { requestsOpen: false } })
    expect((await requestTrack()).statusCode).toBe(409)
  })

  it('hides an opted-out artist from the library and declines their open requests', async () => {
    expect((await requestTrack()).statusCode).toBe(201)
    const optOut = await app.inject({
      method: 'PATCH',
      url: '/api/me/channel/ai-dj',
      headers: { cookie: artistCookie },
      payload: { optOut: true },
    })
    expect(optOut.json()).toEqual({ optOut: true })
    expect((await library()).tracks).toEqual([])
    const request = await prisma.songRequest.findFirst({ where: { channelId: stationId } })
    expect(request?.status).toBe('DECLINED')

    const read = await app.inject({
      method: 'GET',
      url: '/api/me/channel/ai-dj',
      headers: { cookie: artistCookie },
    })
    expect(read.json()).toEqual({ optOut: true })
  })
})
