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

const PREFIX = 'me-events-'

describe('My events', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let artistId: string
  let artistCookie: string
  let otherId: string
  let otherCookie: string
  let followerId: string

  const body = (overrides: Record<string, unknown> = {}) => ({
    title: `${PREFIX}gig`,
    place: 'Tavastia',
    location: 'Helsinki',
    startAt: '2031-05-01T18:00:00.000Z',
    ...overrides,
  })

  const send = (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    cookie: string | null = artistCookie,
    payload?: unknown,
  ) =>
    app.inject({
      method,
      url,
      ...(cookie ? { headers: { cookie } } : {}),
      ...(payload === undefined ? {} : { payload: payload as object }),
    })

  const create = async (overrides: Record<string, unknown> = {}, cookie = artistCookie) => {
    const res = await send('POST', '/api/me/events', cookie, body(overrides))
    expect(res.statusCode).toBe(201)
    return res.json() as { id: string }
  }

  const stored = (id: string) => prisma.artistEvent.findUniqueOrThrow({ where: { id } })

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
    const other = await make('other')
    const follower = await make('follower')
    artistId = artist.id
    otherId = other.id
    followerId = follower.id
    artistCookie = await sessionCookieFor(prisma, artist.id)
    otherCookie = await sessionCookieFor(prisma, other.id)
    await prisma.artistFollow.create({
      data: { artistUserId: artist.id, followerUserId: follower.id },
    })
  })

  afterAll(async () => {
    await prisma.artistEvent.deleteMany({ where: { userId: { in: [artistId, otherId] } } })
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('requires a signed-in user on every route', async () => {
    const event = await create({ status: 'DRAFT' })
    const calls = [
      ['GET', '/api/me/events', undefined],
      ['POST', '/api/me/events', body()],
      ['PATCH', `/api/me/events/${event.id}`, { title: 'renamed' }],
      ['POST', `/api/me/events/${event.id}/publish`, undefined],
      ['POST', `/api/me/events/${event.id}/cancel`, undefined],
      ['DELETE', `/api/me/events/${event.id}`, undefined],
    ] as const
    for (const [method, url, payload] of calls) {
      const res = await send(method, url, null, payload)
      expect(res.statusCode, `${method} ${url}`).toBe(401)
    }
    expect(await stored(event.id)).toMatchObject({ title: `${PREFIX}gig`, status: 'DRAFT' })
    expect(await prisma.artistEvent.count({ where: { userId: artistId } })).toBe(1)
  })

  it('creates a published public event by default and records it', async () => {
    const res = await send(
      'POST',
      '/api/me/events',
      artistCookie,
      body({
        title: `  ${PREFIX}launch  `,
        description: '  Doors at 18  ',
        eventUrl: 'https://example.com/e',
        ticketUrl: 'https://example.com/t',
        endAt: '2031-05-01T22:00:00.000Z',
        timezone: 'Europe/Helsinki',
      }),
    )
    expect(res.statusCode).toBe(201)
    expect(res.json()).toMatchObject({
      title: `${PREFIX}launch`,
      description: 'Doors at 18',
      place: 'Tavastia',
      location: 'Helsinki',
      eventUrl: 'https://example.com/e',
      ticketUrl: 'https://example.com/t',
      imageUrl: null,
      startAt: '2031-05-01T18:00:00.000Z',
      endAt: '2031-05-01T22:00:00.000Z',
      timezone: 'Europe/Helsinki',
      visibility: 'PUBLIC',
      status: 'PUBLISHED',
      venue: null,
      participants: [],
      gallery: [],
    })
    expect(res.json().publishedAt).not.toBeNull()
    const row = await stored(res.json().id)
    expect(row).toMatchObject({
      userId: artistId,
      status: 'PUBLISHED',
      visibility: 'PUBLIC',
      timezone: 'Europe/Helsinki',
    })
    expect(row.publishedAt).not.toBeNull()
    const notices = await prisma.notification.findMany({
      where: { userId: followerId, type: 'NEW_EVENT' },
    })
    expect(notices.length).toBeGreaterThanOrEqual(1)
  })

  it('keeps a draft private: no publish date and no follower notice', async () => {
    const before = await prisma.notification.count({
      where: { userId: followerId, type: 'NEW_EVENT' },
    })
    const draft = await create({ title: `${PREFIX}draft`, status: 'DRAFT' })
    const row = await stored(draft.id)
    expect(row).toMatchObject({ status: 'DRAFT', publishedAt: null })
    expect(
      await prisma.notification.count({ where: { userId: followerId, type: 'NEW_EVENT' } }),
    ).toBe(before)
  })

  it('rejects invalid create bodies without storing anything', async () => {
    const before = await prisma.artistEvent.count({ where: { userId: artistId } })
    const bad: Array<Record<string, unknown>> = [
      { title: '' },
      { title: '   ' },
      { title: 'x'.repeat(161) },
      { place: '' },
      { location: '' },
      { startAt: 'next friday' },
      { startAt: '2031-05-01' },
      { endAt: '2031-05-01T17:00:00.000Z' },
      { endAt: '2031-05-01T18:00:00.000Z' },
      { eventUrl: 'javascript:alert(1)' },
      { ticketUrl: 'not a url' },
      { imageUrl: 'ftp://example.com/a.png' },
      { timezone: 'Mars/Olympus' },
      { visibility: 'SECRET' },
      { status: 'CANCELLED' },
      { description: 'x'.repeat(2001) },
    ]
    for (const overrides of bad) {
      const res = await send('POST', '/api/me/events', artistCookie, body(overrides))
      expect(res.statusCode, JSON.stringify(overrides)).toBe(400)
    }
    const missing = await send('POST', '/api/me/events', artistCookie, { title: 'only a title' })
    expect(missing.statusCode).toBe(400)
    const unknownVenue = await send(
      'POST',
      '/api/me/events',
      artistCookie,
      body({ venueId: 'no-such-venue' }),
    )
    expect(unknownVenue.statusCode).toBe(400)
    expect(unknownVenue.json().code).toBe('unknown_venue')
    expect(await prisma.artistEvent.count({ where: { userId: artistId } })).toBe(before)
  })

  it('lists only my events, soonest first', async () => {
    const later = await create({
      title: `${PREFIX}list-later`,
      startAt: '2033-01-01T10:00:00.000Z',
    })
    const sooner = await create({
      title: `${PREFIX}list-sooner`,
      startAt: '2032-01-01T10:00:00.000Z',
      status: 'DRAFT',
    })
    const theirs = await create({ title: `${PREFIX}list-theirs` }, otherCookie)

    const res = await send('GET', '/api/me/events')
    expect(res.statusCode).toBe(200)
    const events = res.json() as Array<{ id: string; startAt: string }>
    const ids = events.map((e) => e.id)
    expect(ids).not.toContain(theirs.id)
    expect(ids.indexOf(sooner.id)).toBeLessThan(ids.indexOf(later.id))
    const stamps = events.map((e) => new Date(e.startAt).getTime())
    expect(stamps).toEqual([...stamps].sort((a, b) => a - b))

    const others = await send('GET', '/api/me/events', otherCookie)
    expect((others.json() as Array<{ id: string }>).map((e) => e.id)).toEqual([theirs.id])
  })

  it('edits an event, checking the new end against the stored start', async () => {
    const event = await create({
      title: `${PREFIX}edit`,
      endAt: '2031-05-01T22:00:00.000Z',
    })
    const renamed = await send('PATCH', `/api/me/events/${event.id}`, artistCookie, {
      title: `  ${PREFIX}edited  `,
      place: 'Kulttuuritalo',
    })
    expect(renamed.statusCode).toBe(200)
    expect(renamed.json()).toMatchObject({
      title: `${PREFIX}edited`,
      place: 'Kulttuuritalo',
      location: 'Helsinki',
      endAt: '2031-05-01T22:00:00.000Z',
    })

    const endBeforeStart = await send('PATCH', `/api/me/events/${event.id}`, artistCookie, {
      endAt: '2031-05-01T10:00:00.000Z',
    })
    expect(endBeforeStart.statusCode).toBe(400)
    expect(endBeforeStart.json().error).toBe('endAt must be after startAt')

    const startAfterEnd = await send('PATCH', `/api/me/events/${event.id}`, artistCookie, {
      startAt: '2031-05-02T10:00:00.000Z',
    })
    expect(startAfterEnd.statusCode).toBe(400)

    const cleared = await send('PATCH', `/api/me/events/${event.id}`, artistCookie, {
      endAt: null,
    })
    expect(cleared.statusCode).toBe(200)
    expect(await stored(event.id)).toMatchObject({
      title: `${PREFIX}edited`,
      place: 'Kulttuuritalo',
      endAt: null,
    })
  })

  it('rejects an empty or invalid edit and leaves the event unchanged', async () => {
    const event = await create({ title: `${PREFIX}edit-bad` })
    for (const payload of [{}, { title: '' }, { startAt: 'soon' }, { eventUrl: 'nope' }]) {
      const res = await send('PATCH', `/api/me/events/${event.id}`, artistCookie, payload)
      expect(res.statusCode, JSON.stringify(payload)).toBe(400)
    }
    const unknown = await send('PATCH', '/api/me/events/ghost', artistCookie, { title: 'x' })
    expect(unknown.statusCode).toBe(404)
    expect(unknown.json().error).toBe('Event not found')
    expect((await stored(event.id)).title).toBe(`${PREFIX}edit-bad`)
  })

  it('publishes a draft once, and publishing again changes nothing', async () => {
    const noticeCount = () =>
      prisma.notification.count({ where: { userId: followerId, type: 'NEW_EVENT' } })
    const draft = await create({ title: `${PREFIX}publish`, status: 'DRAFT' })
    const beforePublish = await noticeCount()
    const res = await send('POST', `/api/me/events/${draft.id}/publish`)
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ id: draft.id, status: 'PUBLISHED' })
    const first = await stored(draft.id)
    expect(first.status).toBe('PUBLISHED')
    expect(first.publishedAt).not.toBeNull()
    expect(await noticeCount()).toBe(beforePublish + 1)

    const again = await send('POST', `/api/me/events/${draft.id}/publish`)
    expect(again.statusCode).toBe(200)
    const second = await stored(draft.id)
    expect(second.publishedAt?.getTime()).toBe(first.publishedAt?.getTime())
    expect(await noticeCount()).toBe(beforePublish + 1)
  })

  it('cancels an event but keeps it', async () => {
    const event = await create({ title: `${PREFIX}cancel` })
    const res = await send('POST', `/api/me/events/${event.id}/cancel`)
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ id: event.id, status: 'CANCELLED' })
    expect(await stored(event.id)).toMatchObject({ status: 'CANCELLED' })
    const listed = await send('GET', '/api/me/events')
    expect((listed.json() as Array<{ id: string }>).map((e) => e.id)).toContain(event.id)

    const unknown = await send('POST', '/api/me/events/ghost/cancel')
    expect(unknown.statusCode).toBe(404)
  })

  it('deletes my event with 204 and 404s afterwards', async () => {
    const event = await create({ title: `${PREFIX}delete` })
    const res = await send('DELETE', `/api/me/events/${event.id}`)
    expect(res.statusCode).toBe(204)
    expect(res.body).toBe('')
    expect(await prisma.artistEvent.findUnique({ where: { id: event.id } })).toBeNull()
    const again = await send('DELETE', `/api/me/events/${event.id}`)
    expect(again.statusCode).toBe(404)
    expect(again.json().error).toBe('Event not found')
  })

  it("cannot edit, publish, cancel or delete another artist's event", async () => {
    const theirs = await create({ title: `${PREFIX}theirs`, status: 'DRAFT' }, otherCookie)
    const calls = [
      ['PATCH', `/api/me/events/${theirs.id}`, { title: 'hijacked' }],
      ['POST', `/api/me/events/${theirs.id}/publish`, undefined],
      ['POST', `/api/me/events/${theirs.id}/cancel`, undefined],
      ['DELETE', `/api/me/events/${theirs.id}`, undefined],
    ] as const
    for (const [method, url, payload] of calls) {
      const res = await send(method, url, artistCookie, payload)
      expect(res.statusCode, `${method} ${url}`).toBe(404)
    }
    expect(await stored(theirs.id)).toMatchObject({
      userId: otherId,
      title: `${PREFIX}theirs`,
      status: 'DRAFT',
    })
  })
})
