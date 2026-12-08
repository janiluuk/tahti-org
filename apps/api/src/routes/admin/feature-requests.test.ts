// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const stored = vi.hoisted(() => new Map<string, string>())

vi.mock('../../lib/minio.js', () => ({
  presignedGetUrl: vi.fn(async (key: string) => `https://minio.test/get/${key}`),
  putObjectText: vi.fn(async (key: string, body: string) => {
    stored.set(key, body)
  }),
}))

const PREFIX = 'admin-feature-requests-'
const REPORT_YEAR = 2099

describe('Admin feature requests', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let boardCookie: string
  let boardId: string
  let memberCookie: string
  let proposerId: string
  let openId: string
  let plannedId: string
  let targetId: string

  const patch = (id: string, payload: unknown, cookie = boardCookie) =>
    app.inject({
      method: 'PATCH',
      url: `/api/admin/feature-requests/${id}`,
      headers: { cookie },
      payload: payload as object,
    })

  const reload = (id: string) => prisma.featureRequest.findUniqueOrThrow({ where: { id } })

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
    const member = await createTestArtist(prisma, {
      email: `${PREFIX}member@example.com`,
      username: `${PREFIX}member`,
      isMember: true,
    })
    const proposer = await createTestArtist(prisma, {
      email: `${PREFIX}proposer@example.com`,
      username: `${PREFIX}proposer`,
      displayName: 'Prop Poser',
    })
    boardId = board.id
    proposerId = proposer.id
    boardCookie = await sessionCookieFor(prisma, board.id)
    memberCookie = await sessionCookieFor(prisma, member.id)

    const make = (title: string, status: 'OPEN' | 'PLANNED' = 'OPEN') =>
      prisma.featureRequest.create({
        data: {
          title: `${PREFIX}${title}`,
          description: `${title} description`,
          proposedById: proposerId,
          status,
        },
      })
    openId = (await make('open')).id
    plannedId = (await make('planned', 'PLANNED')).id
    targetId = (await make('target')).id
    await prisma.featureRequestVote.createMany({
      data: [
        { featureRequestId: openId, userId: board.id },
        { featureRequestId: openId, userId: member.id },
      ],
    })
    await prisma.featureRequestComment.create({
      data: { featureRequestId: openId, authorId: member.id, body: 'me too' },
    })
  })

  afterAll(async () => {
    await prisma.featureRequestQuarterlyReport.deleteMany({ where: { year: REPORT_YEAR } })
    await prisma.featureRequest.deleteMany({ where: { title: { startsWith: PREFIX } } })
    await prisma.auditLog.deleteMany({ where: { actorId: boardId } })
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('requires a signed-in board member on every route', async () => {
    const calls = [
      { method: 'GET', url: '/api/admin/feature-requests' },
      {
        method: 'PATCH',
        url: `/api/admin/feature-requests/${openId}`,
        payload: { status: 'DONE' },
      },
      { method: 'GET', url: '/api/admin/feature-requests/reports' },
      { method: 'POST', url: '/api/admin/feature-requests/reports', payload: {} },
    ] as const
    for (const call of calls) {
      const anonymous = await app.inject(call)
      expect(anonymous.statusCode, `${call.method} ${call.url}`).toBe(401)
      const member = await app.inject({ ...call, headers: { cookie: memberCookie } })
      expect(member.statusCode, `${call.method} ${call.url}`).toBe(403)
    }
    expect((await reload(openId)).status).toBe('OPEN')
  })

  it('lists requests with vote and comment counts and filters by status', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/feature-requests',
      headers: { cookie: boardCookie },
    })
    expect(res.statusCode).toBe(200)
    const ours = res.json().filter((f: { title: string }) => f.title.startsWith(PREFIX))
    expect(ours).toHaveLength(3)
    expect(ours[0]).toMatchObject({
      id: openId,
      status: 'OPEN',
      voteCount: 2,
      commentCount: 1,
      youVoted: false,
      proposer: 'Prop Poser',
      proposerUsername: `${PREFIX}proposer`,
      mergedIntoId: null,
      mergedIntoTitle: null,
    })

    const planned = await app.inject({
      method: 'GET',
      url: '/api/admin/feature-requests?status=PLANNED',
      headers: { cookie: boardCookie },
    })
    const plannedOurs = planned.json().filter((f: { title: string }) => f.title.startsWith(PREFIX))
    expect(plannedOurs.map((f: { id: string }) => f.id)).toEqual([plannedId])
    for (const f of planned.json()) expect(f.status).toBe('PLANNED')

    const unknown = await app.inject({
      method: 'GET',
      url: '/api/admin/feature-requests?status=NOPE',
      headers: { cookie: boardCookie },
    })
    expect(unknown.statusCode).toBe(200)
    expect(
      unknown.json().filter((f: { title: string }) => f.title.startsWith(PREFIX)),
    ).toHaveLength(3)
  })

  it('rejects an empty or malformed review body and an unknown request', async () => {
    expect((await patch(openId, {})).statusCode).toBe(400)
    expect((await patch(openId, { status: 'SHIPPED' })).statusCode).toBe(400)
    expect((await patch(openId, { reviewNote: 'x'.repeat(2001) })).statusCode).toBe(400)
    expect((await patch('does-not-exist', { status: 'DONE' })).statusCode).toBe(404)
    expect((await reload(openId)).status).toBe('OPEN')
  })

  it('records the reviewer, note and the voted-in quarter on the first move to planned', async () => {
    const res = await patch(openId, { status: 'PLANNED', reviewNote: '  Next quarter  ' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({
      id: openId,
      status: 'PLANNED',
      reviewNote: 'Next quarter',
      voteCount: 2,
    })
    const row = await reload(openId)
    expect(row.status).toBe('PLANNED')
    expect(row.reviewedById).toBe(boardId)
    expect(row.reviewedAt).not.toBeNull()
    expect(row.votedInYear).toBe(new Date().getUTCFullYear())
    expect(row.votedInQuarter).toBe(Math.floor(new Date().getUTCMonth() / 3) + 1)

    const audit = await prisma.auditLog.findFirst({
      where: { action: 'FEATURE_REQUEST_STATUS_UPDATE', targetId: openId },
    })
    expect(audit?.actorId).toBe(boardId)
    expect(audit?.meta).toMatchObject({ status: 'PLANNED' })
  })

  it('keeps the original voted-in quarter when the status changes again', async () => {
    await prisma.featureRequest.update({
      where: { id: openId },
      data: { votedInYear: 2001, votedInQuarter: 2 },
    })
    expect((await patch(openId, { status: 'DONE' })).statusCode).toBe(200)
    const row = await reload(openId)
    expect(row).toMatchObject({ status: 'DONE', votedInYear: 2001, votedInQuarter: 2 })
  })

  it('does not stamp voted-in for a decline and can update only the note', async () => {
    expect(
      (await patch(targetId, { status: 'DECLINED', reviewNote: 'Out of scope' })).statusCode,
    ).toBe(200)
    expect(await reload(targetId)).toMatchObject({
      status: 'DECLINED',
      reviewNote: 'Out of scope',
      votedInYear: null,
      votedInQuarter: null,
    })
    expect((await patch(targetId, { reviewNote: 'Revisit later' })).statusCode).toBe(200)
    expect(await reload(targetId)).toMatchObject({
      status: 'DECLINED',
      reviewNote: 'Revisit later',
    })
    await prisma.featureRequest.update({ where: { id: targetId }, data: { status: 'OPEN' } })
  })

  it('closes a request as a duplicate and reopens it when the merge is cleared', async () => {
    const dup = await prisma.featureRequest.create({
      data: {
        title: `${PREFIX}duplicate`,
        description: 'same thing',
        proposedById: proposerId,
      },
    })

    const self = await patch(dup.id, { mergedIntoId: dup.id })
    expect(self.statusCode).toBe(400)
    expect(self.json().error).toBe('Cannot merge a request into itself')
    const missing = await patch(dup.id, { mergedIntoId: 'ghost' })
    expect(missing.statusCode).toBe(400)
    expect(missing.json().error).toBe('Merge target not found')
    expect((await reload(dup.id)).status).toBe('OPEN')

    const merged = await patch(dup.id, { mergedIntoId: targetId })
    expect(merged.statusCode).toBe(200)
    expect(merged.json()).toMatchObject({
      status: 'DUPLICATE',
      mergedIntoId: targetId,
      mergedIntoTitle: `${PREFIX}target`,
    })
    expect(await reload(dup.id)).toMatchObject({ status: 'DUPLICATE', mergedIntoId: targetId })

    const cleared = await patch(dup.id, { mergedIntoId: null })
    expect(cleared.statusCode).toBe(200)
    expect(cleared.json()).toMatchObject({ status: 'OPEN', mergedIntoId: null })
    expect(await reload(dup.id)).toMatchObject({ status: 'OPEN', mergedIntoId: null })
  })

  it('generates a quarterly report, stores it and lists it with a download link', async () => {
    const bad = await app.inject({
      method: 'POST',
      url: '/api/admin/feature-requests/reports',
      headers: { cookie: boardCookie },
      payload: { year: REPORT_YEAR, quarter: 5 },
    })
    expect(bad.statusCode).toBe(400)
    const badYear = await app.inject({
      method: 'POST',
      url: '/api/admin/feature-requests/reports',
      headers: { cookie: boardCookie },
      payload: { year: 1999, quarter: 1 },
    })
    expect(badYear.statusCode).toBe(400)
    expect(await prisma.featureRequestQuarterlyReport.count({ where: { year: REPORT_YEAR } })).toBe(
      0,
    )

    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/feature-requests/reports',
      headers: { cookie: boardCookie },
      payload: { year: REPORT_YEAR, quarter: 4 },
    })
    expect(res.statusCode).toBe(200)
    const key = `transparency/reports/${REPORT_YEAR}/feature-requests-q4.md`
    expect(res.json()).toMatchObject({
      ok: true,
      year: REPORT_YEAR,
      quarter: 4,
      downloadUrl: `https://minio.test/get/${key}`,
    })
    expect(res.json().markdown).toContain(`Feature request review Q4 ${REPORT_YEAR}`)
    expect(stored.get(key)).toBe(res.json().markdown)

    const row = await prisma.featureRequestQuarterlyReport.findUniqueOrThrow({
      where: { year_quarter: { year: REPORT_YEAR, quarter: 4 } },
    })
    expect(row).toMatchObject({ storageKey: key, generatedById: boardId })
    expect(res.json().id).toBe(row.id.toString())

    const again = await app.inject({
      method: 'POST',
      url: '/api/admin/feature-requests/reports',
      headers: { cookie: boardCookie },
      payload: { year: REPORT_YEAR, quarter: 4 },
    })
    expect(again.statusCode).toBe(200)
    expect(await prisma.featureRequestQuarterlyReport.count({ where: { year: REPORT_YEAR } })).toBe(
      1,
    )

    const list = await app.inject({
      method: 'GET',
      url: '/api/admin/feature-requests/reports',
      headers: { cookie: boardCookie },
    })
    expect(list.statusCode).toBe(200)
    const listed = list.json().find((r: { year: number }) => r.year === REPORT_YEAR)
    expect(listed).toMatchObject({
      quarter: 4,
      storageKey: key,
      generatedByDisplayName: `${PREFIX}board`,
      downloadUrl: `https://minio.test/get/${key}`,
    })

    const audit = await prisma.auditLog.findFirst({
      where: { action: 'FEATURE_REQUEST_QUARTERLY_REPORT', actorId: boardId },
    })
    expect(audit?.meta).toMatchObject({ year: REPORT_YEAR, quarter: 4 })
  })

  it('defaults the report to the current quarter when the body is empty', async () => {
    const now = new Date()
    const year = now.getUTCFullYear()
    const quarter = Math.floor(now.getUTCMonth() / 3) + 1
    const existing = await prisma.featureRequestQuarterlyReport.findUnique({
      where: { year_quarter: { year, quarter } },
    })
    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/feature-requests/reports',
      headers: { cookie: boardCookie },
      payload: {},
    })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ year, quarter })
    if (!existing) {
      await prisma.featureRequestQuarterlyReport.deleteMany({ where: { year, quarter } })
    }
  })
})
