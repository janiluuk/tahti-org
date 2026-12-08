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

const PREFIX = 'admin-account-restrictions-'

describe('Admin account restrictions', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let boardCookie: string
  let boardId: string
  let memberCookie: string
  let targetId: string
  let targetCookie: string
  let bystanderId: string

  const url = (userId = targetId, suffix = '') => `/api/admin/users/${userId}/restrictions${suffix}`

  const call = (
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    cookie: string | null = boardCookie,
    payload?: unknown,
  ) =>
    app.inject({
      method,
      url: path,
      ...(cookie ? { headers: { cookie } } : {}),
      ...(payload === undefined ? {} : { payload: payload as object }),
    })

  const restrictions = (userId = targetId) =>
    prisma.accountRestriction.findMany({ where: { userId }, orderBy: { bannedAt: 'asc' } })

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const make = (tag: string, extra: { isBoard?: boolean; isMember?: boolean } = {}) =>
      createTestArtist(prisma, {
        email: `${PREFIX}${tag}@example.com`,
        username: `${PREFIX}${tag}`,
        ...extra,
      })
    const board = await make('board', { isBoard: true, isMember: true })
    const member = await make('member', { isMember: true })
    const target = await make('target')
    const bystander = await make('bystander')
    boardId = board.id
    targetId = target.id
    bystanderId = bystander.id
    boardCookie = await sessionCookieFor(prisma, board.id)
    memberCookie = await sessionCookieFor(prisma, member.id)
    targetCookie = await sessionCookieFor(prisma, target.id)
  })

  afterAll(async () => {
    await prisma.accountRestriction.deleteMany({
      where: { userId: { in: [targetId, bystanderId] } },
    })
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('requires a signed-in board member on every route', async () => {
    const restriction = await prisma.accountRestriction.create({
      data: { userId: targetId, type: 'UPLOAD', reason: 'guard check' },
    })
    const calls = [
      ['GET', url(), undefined],
      ['POST', url(), { type: 'UPLOAD', reason: 'nope' }],
      ['DELETE', url(targetId, `/${restriction.id}`), undefined],
    ] as const
    for (const [method, path, payload] of calls) {
      const anonymous = await call(method, path, null, payload)
      expect(anonymous.statusCode, `${method} ${path}`).toBe(401)
      const member = await call(method, path, memberCookie, payload)
      expect(member.statusCode, `${method} ${path}`).toBe(403)
      const subject = await call(method, path, targetCookie, payload)
      expect(subject.statusCode, `${method} ${path}`).toBe(403)
    }
    const rows = await restrictions()
    expect(rows).toHaveLength(1)
    expect(rows[0].liftedAt).toBeNull()
    await prisma.accountRestriction.delete({ where: { id: restriction.id } })
  })

  it('rejects an invalid restriction body and an unknown user without storing anything', async () => {
    const bad: unknown[] = [
      {},
      { type: 'UPLOAD' },
      { reason: 'no type' },
      { type: 'SHADOW', reason: 'bad type' },
      { type: 'UPLOAD', reason: '   ' },
      { type: 'UPLOAD', reason: 'x'.repeat(501) },
      { type: 'UPLOAD', reason: 'ok', durationDays: 0 },
      { type: 'UPLOAD', reason: 'ok', durationDays: 3651 },
      { type: 'UPLOAD', reason: 'ok', durationDays: 1.5 },
      { type: 'UPLOAD', reason: 'ok', durationDays: 'a week' },
    ]
    for (const payload of bad) {
      const res = await call('POST', url(), boardCookie, payload)
      expect(res.statusCode, JSON.stringify(payload)).toBe(400)
    }
    expect(await restrictions()).toHaveLength(0)

    const unknown = await call('POST', url('no-such-user'), boardCookie, {
      type: 'UPLOAD',
      reason: 'who?',
    })
    expect(unknown.statusCode).toBe(404)
    expect(unknown.json().error).toBe('User not found')
  })

  it('records a timed restriction with the reason and the board member who set it', async () => {
    const before = Date.now()
    const res = await call('POST', url(), boardCookie, {
      type: 'LIVE_SHOW_BOOKING',
      reason: '  Repeated no-shows  ',
      durationDays: 7,
    })
    expect(res.statusCode).toBe(201)
    const body = res.json()
    expect(body).toMatchObject({
      type: 'LIVE_SHOW_BOOKING',
      reason: 'Repeated no-shows',
      liftedAt: null,
    })
    const expires = new Date(body.expiresAt).getTime()
    expect(expires).toBeGreaterThanOrEqual(before + 7 * 86_400_000)
    expect(expires).toBeLessThan(Date.now() + 7 * 86_400_000 + 1000)

    const [row] = await restrictions()
    expect(row).toMatchObject({
      id: body.id,
      userId: targetId,
      type: 'LIVE_SHOW_BOOKING',
      reason: 'Repeated no-shows',
      bannedById: boardId,
      liftedAt: null,
    })
    expect(row.expiresAt?.toISOString()).toBe(body.expiresAt)
  })

  it('records an indefinite restriction when no duration is given or it is null', async () => {
    const omitted = await call('POST', url(), boardCookie, { type: 'UPLOAD', reason: 'indef' })
    const nulled = await call('POST', url(), boardCookie, {
      type: 'UPLOAD',
      reason: 'indef null',
      durationDays: null,
    })
    expect(omitted.statusCode).toBe(201)
    expect(nulled.statusCode).toBe(201)
    expect(omitted.json().expiresAt).toBeNull()
    expect(nulled.json().expiresAt).toBeNull()
    const rows = await prisma.accountRestriction.findMany({
      where: { userId: targetId, reason: { in: ['indef', 'indef null'] } },
    })
    expect(rows.map((r) => r.expiresAt)).toEqual([null, null])
  })

  it('signs the user out everywhere only for a login ban', async () => {
    const upload = await call('POST', url(), boardCookie, {
      type: 'UPLOAD',
      reason: 'keep session',
    })
    expect(upload.statusCode).toBe(201)
    expect(await prisma.session.count({ where: { userId: targetId } })).toBeGreaterThan(0)

    const login = await call('POST', url(), boardCookie, { type: 'LOGIN', reason: 'Abuse' })
    expect(login.statusCode).toBe(201)
    expect(await prisma.session.count({ where: { userId: targetId } })).toBe(0)
    const afterBan = await call('GET', '/api/me/themes', targetCookie)
    expect(afterBan.statusCode).toBe(401)

    targetCookie = await sessionCookieFor(prisma, targetId)
  })

  it('lists a user’s restrictions newest first, including lifted ones, and no one else’s', async () => {
    await prisma.accountRestriction.deleteMany({ where: { userId: targetId } })
    const old = await prisma.accountRestriction.create({
      data: {
        userId: targetId,
        type: 'UPLOAD',
        reason: 'older',
        bannedAt: new Date('2026-01-01T00:00:00Z'),
        liftedAt: new Date('2026-01-02T00:00:00Z'),
        bannedById: boardId,
      },
    })
    const recent = await prisma.accountRestriction.create({
      data: {
        userId: targetId,
        type: 'LOGIN',
        reason: 'newer',
        bannedAt: new Date('2026-02-01T00:00:00Z'),
        expiresAt: new Date('2099-01-01T00:00:00Z'),
      },
    })
    await prisma.accountRestriction.create({
      data: { userId: bystanderId, type: 'UPLOAD', reason: 'someone else' },
    })

    const res = await call('GET', url())
    expect(res.statusCode).toBe(200)
    expect(res.json().restrictions).toEqual([
      {
        id: recent.id,
        type: 'LOGIN',
        reason: 'newer',
        bannedAt: '2026-02-01T00:00:00.000Z',
        expiresAt: '2099-01-01T00:00:00.000Z',
        liftedAt: null,
        bannedByUsername: null,
      },
      {
        id: old.id,
        type: 'UPLOAD',
        reason: 'older',
        bannedAt: '2026-01-01T00:00:00.000Z',
        expiresAt: null,
        liftedAt: '2026-01-02T00:00:00.000Z',
        bannedByUsername: `${PREFIX}board`,
      },
    ])

    const empty = await call('GET', url('no-such-user'))
    expect(empty.statusCode).toBe(200)
    expect(empty.json()).toEqual({ restrictions: [] })
  })

  it('lifts a restriction once, keeping the first lift time', async () => {
    await prisma.accountRestriction.deleteMany({ where: { userId: targetId } })
    const created = await call('POST', url(), boardCookie, { type: 'UPLOAD', reason: 'lift me' })
    const id = created.json().id as string

    const lifted = await call('DELETE', url(targetId, `/${id}`))
    expect(lifted.statusCode).toBe(200)
    expect(lifted.json()).toEqual({ ok: true })
    const first = await prisma.accountRestriction.findUniqueOrThrow({ where: { id } })
    expect(first.liftedAt).not.toBeNull()

    const again = await call('DELETE', url(targetId, `/${id}`))
    expect(again.statusCode).toBe(200)
    const second = await prisma.accountRestriction.findUniqueOrThrow({ where: { id } })
    expect(second.liftedAt?.getTime()).toBe(first.liftedAt?.getTime())
    expect(await prisma.accountRestriction.count({ where: { id } })).toBe(1)
  })

  it('cannot lift a restriction through another user’s url or an unknown id', async () => {
    const created = await call('POST', url(), boardCookie, { type: 'UPLOAD', reason: 'wrong user' })
    const id = created.json().id as string

    const wrongUser = await call('DELETE', url(bystanderId, `/${id}`))
    expect(wrongUser.statusCode).toBe(404)
    expect(wrongUser.json().error).toBe('Restriction not found')
    const unknown = await call('DELETE', url(targetId, '/no-such-restriction'))
    expect(unknown.statusCode).toBe(404)
    const row = await prisma.accountRestriction.findUniqueOrThrow({ where: { id } })
    expect(row.liftedAt).toBeNull()
  })
})
