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

const PREFIX = 'missed-live-admin-'

describe('admin missed live shows', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let boardCookie: string
  let memberCookie: string
  let openId: string
  let doneId: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const board = await createTestArtist(prisma, {
      email: `${PREFIX}board@example.com`,
      username: `${PREFIX}board`,
      isBoard: true,
    })
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: `${PREFIX}artist`,
      displayName: 'Missed Artist',
    })
    boardCookie = await sessionCookieFor(prisma, board.id)
    memberCookie = await sessionCookieFor(prisma, artist.id)
    const channelId = artist.channel!.id
    const series = await prisma.liveShowSeries.create({ data: { channelId, name: 'Weekly' } })
    const show = (title: string, hoursAgo: number) =>
      prisma.scheduledLiveShow.create({
        data: {
          channelId,
          seriesId: series.id,
          title,
          showType: 'LIVE_SET',
          autoPublish: true,
          visibility: 'PUBLIC',
          startAt: new Date(Date.now() - hoursAgo * 3_600_000),
        },
      })
    const missed = await show('Missed Tuesday', 30)
    const older = await show('Missed Monday', 54)
    openId = (
      await prisma.missedLiveShowFlag.create({
        data: { scheduledLiveShowId: missed.id, channelId },
      })
    ).id.toString()
    doneId = (
      await prisma.missedLiveShowFlag.create({
        data: {
          scheduledLiveShowId: older.id,
          channelId,
          status: 'DISMISSED',
          detectedAt: new Date(Date.now() - 50 * 3_600_000),
        },
      })
    ).id.toString()
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('is for board members only', async () => {
    const anon = await app.inject({ method: 'GET', url: '/api/admin/missed-live-shows' })
    expect(anon.statusCode).toBe(401)
    const member = await app.inject({
      method: 'GET',
      url: '/api/admin/missed-live-shows',
      headers: { cookie: memberCookie },
    })
    expect(member.statusCode).toBe(403)
  })

  it('lists flags newest first with the show and artist, filtered by status', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/missed-live-shows',
      headers: { cookie: boardCookie },
    })
    expect(res.statusCode).toBe(200)
    const ours = (res.json().flags as Array<{ id: string; status: string }>).filter((f) =>
      [openId, doneId].includes(f.id),
    )
    expect(ours.map((f) => f.id)).toEqual([openId, doneId])
    const open = res.json().flags.find((f: { id: string }) => f.id === openId)
    expect(open).toMatchObject({
      status: 'OPEN',
      scheduledLiveShow: { title: 'Missed Tuesday' },
      channel: { username: `${PREFIX}artist`, displayName: 'Missed Artist' },
    })

    const filtered = await app.inject({
      method: 'GET',
      url: '/api/admin/missed-live-shows?status=DISMISSED',
      headers: { cookie: boardCookie },
    })
    const ids = (filtered.json().flags as Array<{ id: string; status: string }>).map(
      (f) => f.status,
    )
    expect(new Set(ids)).toEqual(new Set(['DISMISSED']))
  })

  it('resolves a flag with a note and reopens it without the resolver', async () => {
    const resolved = await app.inject({
      method: 'PATCH',
      url: `/api/admin/missed-live-shows/${openId}`,
      headers: { cookie: boardCookie },
      payload: { status: 'ACTIONED', resolutionNote: 'Artist was ill' },
    })
    expect(resolved.statusCode).toBe(200)
    expect(resolved.json()).toMatchObject({ status: 'ACTIONED', resolutionNote: 'Artist was ill' })
    expect(resolved.json().resolvedAt).toEqual(expect.any(String))

    const reopened = await app.inject({
      method: 'PATCH',
      url: `/api/admin/missed-live-shows/${openId}`,
      headers: { cookie: boardCookie },
      payload: { status: 'OPEN' },
    })
    expect(reopened.json()).toMatchObject({
      status: 'OPEN',
      resolutionNote: 'Artist was ill',
      resolvedAt: null,
    })
  })

  it('answers 404 for an unknown flag and 400 for a bad status', async () => {
    const missing = await app.inject({
      method: 'PATCH',
      url: '/api/admin/missed-live-shows/999999999',
      headers: { cookie: boardCookie },
      payload: { status: 'ACTIONED' },
    })
    expect(missing.statusCode).toBe(404)
    const bad = await app.inject({
      method: 'PATCH',
      url: `/api/admin/missed-live-shows/${openId}`,
      headers: { cookie: boardCookie },
      payload: { status: 'NOPE' },
    })
    expect(bad.statusCode).toBe(400)
  })
})
