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

const PREFIX = 'my-reports-'

describe('GET /api/me/reports', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let cookie: string
  let otherCookie: string
  let copycatCookie: string
  let boardCookie: string
  let meId: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const copycat = await createTestArtist(prisma, {
      email: `${PREFIX}copycat@example.com`,
      username: 'my-reports-copycat',
      displayName: 'Copycat',
    })
    const board = await createTestArtist(prisma, {
      email: `${PREFIX}board@example.com`,
      username: 'my-reports-board',
      isBoard: true,
      isMember: true,
    })
    boardCookie = await sessionCookieFor(prisma, board.id)
    const me = await createTestArtist(prisma, {
      email: `${PREFIX}me@example.com`,
      username: 'my-reports-me',
    })
    const other = await createTestArtist(prisma, {
      email: `${PREFIX}other@example.com`,
      username: 'my-reports-other',
    })
    meId = me.id
    cookie = await sessionCookieFor(prisma, me.id)
    copycatCookie = await sessionCookieFor(prisma, copycat.id)
    otherCookie = await sessionCookieFor(prisma, other.id)
  })

  afterAll(async () => {
    await prisma.contentReport.deleteMany({ where: { targetId: 'my-reports-copycat' } })
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('lists an impersonation report to the person who filed it, with its status', async () => {
    const filed = await app.inject({
      method: 'POST',
      url: '/api/v1/reports',
      headers: { cookie },
      payload: { targetType: 'CHANNEL', targetId: 'my-reports-copycat', reason: 'IMPERSONATION' },
    })
    expect(filed.statusCode).toBe(201)
    const reportId = filed.json().reportId as string
    await prisma.contentReport.update({
      where: { id: BigInt(reportId) },
      data: { status: 'ACTIONED', resolvedAt: new Date(), resolutionNote: 'internal' },
    })

    const mine = await app.inject({ method: 'GET', url: '/api/me/reports', headers: { cookie } })
    expect(mine.statusCode).toBe(200)
    const [report] = mine.json().reports
    expect(report).toMatchObject({
      id: reportId,
      targetType: 'CHANNEL',
      targetLabel: expect.any(String),
      reason: 'IMPERSONATION',
      status: 'ACTIONED',
    })
    expect(report.resolutionNote).toBeUndefined()

    const theirs = await app.inject({
      method: 'GET',
      url: '/api/me/reports',
      headers: { cookie: otherCookie },
    })
    expect(theirs.json().reports).toEqual([])
    const anon = await app.inject({ method: 'GET', url: '/api/me/reports' })
    expect(anon.statusCode).toBe(401)
  })

  it('shows the reported artist that their channel was reported and where it stands, not by whom', async () => {
    const about = await app.inject({
      method: 'GET',
      url: '/api/me/reports/about-me',
      headers: { cookie: copycatCookie },
    })
    expect(about.statusCode).toBe(200)
    const [report] = about.json().reports
    expect(report).toMatchObject({
      targetType: 'CHANNEL',
      reason: 'IMPERSONATION',
      status: 'ACTIONED',
    })
    expect(report.reporterId).toBeUndefined()
    expect(report.details).toBeUndefined()

    const notMine = await app.inject({
      method: 'GET',
      url: '/api/me/reports/about-me',
      headers: { cookie },
    })
    expect(notMine.json().reports).toEqual([])
  })

  it('tells the reporter when the board closes their report', async () => {
    const filed = await app.inject({
      method: 'POST',
      url: '/api/v1/reports',
      headers: { cookie },
      payload: { targetType: 'CHANNEL', targetId: 'my-reports-copycat', reason: 'SPAM' },
    })
    const reportId = filed.json().reportId as string
    const closed = await app.inject({
      method: 'PATCH',
      url: `/api/admin/content-reports/${reportId}`,
      headers: { cookie: boardCookie },
      payload: { status: 'DISMISSED' },
    })
    expect(closed.statusCode).toBe(200)
    const notes = await prisma.notification.findMany({
      where: { userId: meId, type: 'CONTENT_REPORT_RESOLVED' },
    })
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatchObject({ title: 'Your report was reviewed', url: '/settings/reports' })
  })
})
