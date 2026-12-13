// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'

vi.mock('../../lib/minio.js', () => ({
  objectExists: vi.fn(async () => true),
  presignedGetUrl: vi.fn(async (key: string) => `https://minio.test/${key}`),
}))

import { activeRadioShow, helsinkiWeekMinute, prisma } from '@tahti/db'
import { TAHTI_RADIO_SLUG } from '@tahti/shared'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const PREFIX = 'radio-shows-'

describe('Tahti Radio named shows', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let boardCookie: string
  let listenerCookie: string
  let radioChannelId: string
  let picked: string
  let jazz: string
  let other: string
  let showId: string
  let artistChannelId: string

  const nowSlot = () => {
    const { minute } = helsinkiWeekMinute(new Date())
    const start = Math.max(0, minute - 30)
    return {
      dayOfWeek: Math.floor(start / 1440),
      startMinute: start % 1440,
      durationMinutes: 120,
    }
  }

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)

    const board = await createTestArtist(prisma, {
      email: `${PREFIX}board@example.com`,
      username: `${PREFIX}board`,
      isBoard: true,
      isMember: true,
    })
    boardCookie = await sessionCookieFor(prisma, board.id)
    const listener = await createTestArtist(prisma, {
      email: `${PREFIX}listener@example.com`,
      username: `${PREFIX}listener`,
    })
    listenerCookie = await sessionCookieFor(prisma, listener.id)

    let radio = await prisma.channel.findUnique({
      where: { slug: TAHTI_RADIO_SLUG },
      select: { id: true },
    })
    if (!radio) {
      const owner = await createTestArtist(prisma, {
        email: `${PREFIX}radio@example.com`,
        username: TAHTI_RADIO_SLUG,
      })
      radio = { id: owner.channel!.id }
    }
    radioChannelId = radio.id
    await prisma.radioShowTheme.deleteMany({ where: { channelId: radioChannelId } })

    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: `${PREFIX}artist`,
    })
    artistChannelId = artist.channel!.id
    const make = async (title: string, genre: string | null) =>
      (
        await prisma.sound.create({
          data: {
            channelId: artist.channel!.id,
            title: `${PREFIX}${title}`,
            status: 'READY',
            isPublic: true,
            genre,
            mp3Key: `${PREFIX}${title}.mp3`,
            durationSec: 180,
          },
          select: { id: true },
        })
      ).id
    picked = await make('picked', null)
    jazz = await make('jazz', 'Jazz')
    other = await make('other', 'Techno')
  })

  afterAll(async () => {
    await prisma.radioShowTheme.deleteMany({ where: { channelId: radioChannelId } })
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('keeps show editing to the board', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/tahti-radio/shows',
      headers: { cookie: listenerCookie },
      payload: { name: 'Nope' },
    })
    expect(res.statusCode).toBe(403)
  })

  it('creates a show with tracks, genres and a slot on air now', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/tahti-radio/shows',
      headers: { cookie: boardCookie },
      payload: {
        name: 'Mitä täällä tapahtuu',
        description: 'Mellow guitars for a slow evening',
        soundIds: [picked],
        genres: ['Jazz'],
        slots: [nowSlot()],
      },
    })
    expect(res.statusCode).toBe(201)
    showId = res.json().id

    const list = await app.inject({
      method: 'GET',
      url: '/api/admin/tahti-radio/shows',
      headers: { cookie: boardCookie },
    })
    const [show] = list.json().shows
    expect(show).toMatchObject({ name: 'Mitä täällä tapahtuu', genres: ['jazz'] })
    expect(show.tracks.map((t: { id: string }) => t.id)).toEqual([picked])
  })

  it('refuses a slot that overlaps another show', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/tahti-radio/shows',
      headers: { cookie: boardCookie },
      payload: { name: 'Clash', slots: [nowSlot()] },
    })
    expect(res.statusCode).toBe(409)
  })

  it('lists the show on air and its next airing publicly', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/radio/shows' })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.onAir).toMatchObject({ id: showId, name: 'Mitä täällä tapahtuu' })
    expect(body.upcoming[0]).toMatchObject({ showId })
    expect(body.shows[0].slots).toHaveLength(1)
  })

  it('airs the picked tracks then the genre tracks during the slot', async () => {
    const show = await activeRadioShow(prisma, radioChannelId)
    expect(show?.id).toBe(showId)
    const { internalSecret } = (await import('../../config.js')).config
    const res = await app.inject({
      method: 'GET',
      url: `/internal/channels/${radioChannelId}/fallback.m3u?secret=${internalSecret}`,
    })
    expect(res.statusCode).toBe(200)
    expect(res.body).toContain(`${PREFIX}picked`)
    expect(res.body).toContain(`${PREFIX}jazz`)
    expect(res.body).not.toContain(`${PREFIX}other`)
  })

  it('labels now playing with the show only for its own tracks', async () => {
    const setNowPlaying = (soundId: string) =>
      prisma.channel.update({
        where: { id: radioChannelId },
        data: {
          nowPlayingSoundId: soundId,
          nowPlayingTitle: 'x',
          nowPlayingArtistName: 'y',
          nowPlayingUpdatedAt: new Date(),
        },
      })
    await setNowPlaying(jazz)
    let res = await app.inject({
      method: 'GET',
      url: `/api/v1/radio/show/${TAHTI_RADIO_SLUG}/now-playing`,
    })
    expect(res.json().show).toMatchObject({ id: showId })
    await setNowPlaying(other)
    res = await app.inject({
      method: 'GET',
      url: `/api/v1/radio/show/${TAHTI_RADIO_SLUG}/now-playing`,
    })
    expect(res.json().show).toBeNull()
  })

  it('takes tagged tracks inside the tempo window', async () => {
    const make = async (title: string, bpm: number | null, bpmDetected: number | null) =>
      (
        await prisma.sound.create({
          data: {
            channelId: artistChannelId,
            title: `${PREFIX}${title}`,
            status: 'READY',
            isPublic: true,
            tags: ['night'],
            bpm,
            bpmDetected,
            mp3Key: `${PREFIX}${title}.mp3`,
            durationSec: 180,
          },
          select: { id: true },
        })
      ).id
    await make('tagfast', 128, null)
    await make('tagslow', 90, 128)
    await make('tagdetected', null, 125)
    const bad = await app.inject({
      method: 'PUT',
      url: `/api/admin/tahti-radio/shows/${showId}`,
      headers: { cookie: boardCookie },
      payload: { name: 'Night', bpmMin: 130, bpmMax: 120, slots: [nowSlot()] },
    })
    expect(bad.statusCode).toBe(400)
    const put = await app.inject({
      method: 'PUT',
      url: `/api/admin/tahti-radio/shows/${showId}`,
      headers: { cookie: boardCookie },
      payload: { name: 'Night', tags: ['Night'], bpmMin: 120, bpmMax: 130, slots: [nowSlot()] },
    })
    expect(put.statusCode).toBe(200)
    const list = await app.inject({
      method: 'GET',
      url: '/api/admin/tahti-radio/shows',
      headers: { cookie: boardCookie },
    })
    expect(list.json().shows[0]).toMatchObject({ tags: ['night'], bpmMin: 120, bpmMax: 130 })
    const { internalSecret } = (await import('../../config.js')).config
    const res = await app.inject({
      method: 'GET',
      url: `/internal/channels/${radioChannelId}/fallback.m3u?secret=${internalSecret}`,
    })
    expect(res.body).toContain(`${PREFIX}tagfast`)
    expect(res.body).toContain(`${PREFIX}tagdetected`)
    expect(res.body).not.toContain(`${PREFIX}tagslow`)
    expect(res.body).not.toContain(`${PREFIX}jazz`)
  })

  it('edits and deletes a show', async () => {
    const put = await app.inject({
      method: 'PUT',
      url: `/api/admin/tahti-radio/shows/${showId}`,
      headers: { cookie: boardCookie },
      payload: { name: 'Renamed', slots: [] },
    })
    expect(put.statusCode).toBe(200)
    expect((await activeRadioShow(prisma, radioChannelId))?.id).toBeUndefined()
    const del = await app.inject({
      method: 'DELETE',
      url: `/api/admin/tahti-radio/shows/${showId}`,
      headers: { cookie: boardCookie },
    })
    expect(del.statusCode).toBe(200)
    expect(await prisma.radioShowTheme.count({ where: { id: showId } })).toBe(0)
  })
})
