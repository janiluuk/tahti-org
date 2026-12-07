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

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await createTestArtist(prisma, {
      email: `${PREFIX}copycat@example.com`,
      username: 'my-reports-copycat',
      displayName: 'Copycat',
    })
    const me = await createTestArtist(prisma, {
      email: `${PREFIX}me@example.com`,
      username: 'my-reports-me',
    })
    const other = await createTestArtist(prisma, {
      email: `${PREFIX}other@example.com`,
      username: 'my-reports-other',
    })
    cookie = await sessionCookieFor(prisma, me.id)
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
})
