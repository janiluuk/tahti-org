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

const PREFIX = 'event-listing-admin-'
const DAY = 24 * 60 * 60 * 1000

describe('PATCH /api/admin/events/:id/listing', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let boardCookie: string
  let artistCookie: string
  let listingId: string
  let ownEventId: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const host = await createTestArtist(prisma, {
      email: `${PREFIX}host@example.com`,
      username: `${PREFIX}host`,
    })
    artistCookie = await sessionCookieFor(prisma, host.id)
    const board = await createTestArtist(prisma, {
      email: `${PREFIX}board@example.com`,
      username: `${PREFIX}board`,
      isMember: true,
      isBoard: true,
    })
    boardCookie = await sessionCookieFor(prisma, board.id)
    const base = {
      userId: host.id,
      place: 'Tavastia',
      location: 'Helsinki',
      startAt: new Date(Date.now() + 3 * DAY),
    }
    listingId = (
      await prisma.artistEvent.create({
        data: {
          ...base,
          title: `${PREFIX}listing`,
          status: 'PUBLISHED',
          publishedAt: new Date(),
          externalSource: 'linkedevents-helsinki',
          externalId: `${PREFIX}1`,
        },
      })
    ).id
    ownEventId = (await prisma.artistEvent.create({ data: { ...base, title: `${PREFIX}own` } })).id
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  const patch = (id: string, hidden: boolean, cookie = boardCookie) =>
    app.inject({
      method: 'PATCH',
      url: `/api/admin/events/${id}/listing`,
      headers: { cookie },
      payload: { hidden },
    })

  const upcomingTitles = async () =>
    (await app.inject({ method: 'GET', url: '/api/v1/events/upcoming?limit=50' }))
      .json()
      .map((e: { title: string }) => e.title)
      .filter((title: string) => title.startsWith(PREFIX))

  it('hides an imported listing from public lists and shows it again, with an audit row', async () => {
    expect(await upcomingTitles()).toContain(`${PREFIX}listing`)
    const hide = await patch(listingId, true)
    expect(hide.statusCode).toBe(200)
    expect(hide.json()).toEqual({ id: listingId, status: 'DRAFT', hidden: true })
    expect(await upcomingTitles()).not.toContain(`${PREFIX}listing`)
    const row = await prisma.artistEvent.findUniqueOrThrow({ where: { id: listingId } })
    expect(row.publishedAt).not.toBeNull()
    expect(
      await prisma.auditLog.count({
        where: { action: 'EVENT_LISTING_HIDDEN', targetId: listingId },
      }),
    ).toBe(1)

    const show = await patch(listingId, false)
    expect(show.json()).toMatchObject({ status: 'PUBLISHED', hidden: false })
    expect(await upcomingTitles()).toContain(`${PREFIX}listing`)
  })

  it("refuses an artist's own event and anyone off the board", async () => {
    expect((await patch(ownEventId, true)).statusCode).toBe(409)
    expect((await patch(listingId, true, artistCookie)).statusCode).toBe(403)
    expect((await patch('missing-event', true)).statusCode).toBe(404)
  })
})
