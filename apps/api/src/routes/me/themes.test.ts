// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

/* eslint-disable no-restricted-syntax */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const PREFIX = 'me-themes-'

describe('My themes', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let ownerId: string
  let ownerCookie: string
  let otherId: string
  let otherCookie: string

  const light = { '--color-primary': '#112233', '--color-background': '#ffffff' }
  const dark = { '--color-primary': '#aabbcc', '--color-background': '#000000' }

  const send = (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    cookie: string | null = ownerCookie,
    payload?: unknown,
  ) =>
    app.inject({
      method,
      url,
      ...(cookie ? { headers: { cookie } } : {}),
      ...(payload === undefined ? {} : { payload: payload as object }),
    })

  const create = async (name: string, cookie = ownerCookie) => {
    const res = await send('POST', '/api/me/themes', cookie, { name, vars: light, dark })
    expect(res.statusCode).toBe(201)
    return res.json() as { id: string; name: string }
  }

  const seed = (
    userId: string,
    name: string,
    data: { visibility?: 'PRIVATE' | 'PENDING_REVIEW' | 'REJECTED'; moderationNote?: string } = {},
  ) =>
    prisma.theme.create({
      data: { userId, name, varsJson: light, darkJson: dark, ...data },
    })

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const owner = await createTestArtist(prisma, {
      email: `${PREFIX}owner@example.com`,
      username: `${PREFIX}owner`,
    })
    const other = await createTestArtist(prisma, {
      email: `${PREFIX}other@example.com`,
      username: `${PREFIX}other`,
    })
    ownerId = owner.id
    otherId = other.id
    ownerCookie = await sessionCookieFor(prisma, owner.id)
    otherCookie = await sessionCookieFor(prisma, other.id)
  })

  afterAll(async () => {
    await prisma.theme.deleteMany({ where: { userId: { in: [ownerId, otherId] } } })
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('requires a signed-in user on every route', async () => {
    const theme = await seed(ownerId, `${PREFIX}guarded`)
    const calls = [
      ['GET', '/api/me/themes', undefined],
      ['POST', '/api/me/themes', { name: 'x', vars: light, dark }],
      ['PATCH', `/api/me/themes/${theme.id}`, { name: 'renamed' }],
      ['DELETE', `/api/me/themes/${theme.id}`, undefined],
      ['POST', `/api/me/themes/${theme.id}/submit-public`, undefined],
    ] as const
    for (const [method, url, payload] of calls) {
      const res = await send(method, url, null, payload)
      expect(res.statusCode, `${method} ${url}`).toBe(401)
    }
    const stored = await prisma.theme.findUniqueOrThrow({ where: { id: theme.id } })
    expect(stored).toMatchObject({ name: `${PREFIX}guarded`, visibility: 'PRIVATE' })
  })

  it('creates a private theme owned by the caller', async () => {
    const res = await send('POST', '/api/me/themes', ownerCookie, {
      name: `  ${PREFIX}sunrise  `,
      vars: light,
      dark,
    })
    expect(res.statusCode).toBe(201)
    expect(res.json()).toMatchObject({
      name: `${PREFIX}sunrise`,
      vars: light,
      dark,
      visibility: 'PRIVATE',
      moderationNote: null,
      prStatus: 'NONE',
      prUrl: null,
    })
    const stored = await prisma.theme.findUniqueOrThrow({ where: { id: res.json().id } })
    expect(stored).toMatchObject({
      userId: ownerId,
      name: `${PREFIX}sunrise`,
      varsJson: light,
      darkJson: dark,
    })
  })

  it('rejects an invalid theme body', async () => {
    const before = await prisma.theme.count({ where: { userId: ownerId } })
    const bad: unknown[] = [
      {},
      { name: '', vars: light, dark },
      { name: '   ', vars: light, dark },
      { name: 'x'.repeat(81), vars: light, dark },
      { name: 'No dark', vars: light },
      { name: 'No vars', dark },
      { name: 'Bad vars', vars: { '--a': 1 }, dark },
      { name: 'Array vars', vars: ['#fff'], dark },
    ]
    for (const payload of bad) {
      const res = await send('POST', '/api/me/themes', ownerCookie, payload)
      expect(res.statusCode, JSON.stringify(payload)).toBe(400)
    }
    expect(await prisma.theme.count({ where: { userId: ownerId } })).toBe(before)
  })

  it('lists only my themes, newest first', async () => {
    const older = await seed(ownerId, `${PREFIX}list-older`)
    await prisma.theme.update({
      where: { id: older.id },
      data: { createdAt: new Date('2026-01-01T00:00:00Z') },
    })
    const newest = await create(`${PREFIX}list-newest`)
    await seed(otherId, `${PREFIX}list-theirs`)

    const res = await send('GET', '/api/me/themes')
    expect(res.statusCode).toBe(200)
    const names = (res.json().themes as Array<{ name: string }>).map((t) => t.name)
    expect(names).not.toContain(`${PREFIX}list-theirs`)
    expect(names.indexOf(newest.name)).toBeLessThan(names.indexOf(`${PREFIX}list-older`))

    const others = await send('GET', '/api/me/themes', otherCookie)
    expect((others.json().themes as Array<{ name: string }>).map((t) => t.name)).toEqual([
      `${PREFIX}list-theirs`,
    ])
  })

  it('patches the name and colours of a private theme, leaving other fields alone', async () => {
    const theme = await create(`${PREFIX}patch`)
    const renamed = await send('PATCH', `/api/me/themes/${theme.id}`, ownerCookie, {
      name: `  ${PREFIX}patched  `,
    })
    expect(renamed.statusCode).toBe(200)
    expect(renamed.json()).toMatchObject({ name: `${PREFIX}patched`, vars: light, dark })

    const newDark = { '--color-primary': '#ff00ff' }
    const recoloured = await send('PATCH', `/api/me/themes/${theme.id}`, ownerCookie, {
      dark: newDark,
    })
    expect(recoloured.statusCode).toBe(200)
    const stored = await prisma.theme.findUniqueOrThrow({ where: { id: theme.id } })
    expect(stored).toMatchObject({ name: `${PREFIX}patched`, varsJson: light, darkJson: newDark })
  })

  it('rejects an empty or invalid patch and an unknown theme', async () => {
    const theme = await create(`${PREFIX}patch-bad`)
    for (const payload of [{}, { name: '' }, { name: 'x'.repeat(81) }, { vars: { a: 1 } }]) {
      const res = await send('PATCH', `/api/me/themes/${theme.id}`, ownerCookie, payload)
      expect(res.statusCode, JSON.stringify(payload)).toBe(400)
    }
    const unknown = await send('PATCH', '/api/me/themes/ghost', ownerCookie, { name: 'x' })
    expect(unknown.statusCode).toBe(404)
    expect(unknown.json().error).toBe('Theme not found')
    const stored = await prisma.theme.findUniqueOrThrow({ where: { id: theme.id } })
    expect(stored.name).toBe(`${PREFIX}patch-bad`)
  })

  it("cannot read, edit, delete or submit another user's theme", async () => {
    const theirs = await seed(otherId, `${PREFIX}not-yours`)
    const patch = await send('PATCH', `/api/me/themes/${theirs.id}`, ownerCookie, { name: 'mine' })
    expect(patch.statusCode).toBe(404)
    const del = await send('DELETE', `/api/me/themes/${theirs.id}`, ownerCookie)
    expect(del.statusCode).toBe(404)
    const submit = await send('POST', `/api/me/themes/${theirs.id}/submit-public`, ownerCookie)
    expect(submit.statusCode).toBe(404)
    const stored = await prisma.theme.findUniqueOrThrow({ where: { id: theirs.id } })
    expect(stored).toMatchObject({
      userId: otherId,
      name: `${PREFIX}not-yours`,
      visibility: 'PRIVATE',
    })
  })

  it('submits a private theme for review and notifies the owner', async () => {
    const theme = await create(`${PREFIX}submit`)
    const res = await send('POST', `/api/me/themes/${theme.id}/submit-public`)
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ id: theme.id, visibility: 'PENDING_REVIEW' })
    const stored = await prisma.theme.findUniqueOrThrow({ where: { id: theme.id } })
    expect(stored.visibility).toBe('PENDING_REVIEW')
    const notices = await prisma.notification.findMany({
      where: { userId: ownerId, type: 'THEME_UNDER_REVIEW' },
    })
    expect(notices.some((n) => n.title.includes(`${PREFIX}submit`))).toBe(true)
  })

  it('locks a theme while it is under review', async () => {
    const pending = await seed(ownerId, `${PREFIX}locked`, { visibility: 'PENDING_REVIEW' })
    const patch = await send('PATCH', `/api/me/themes/${pending.id}`, ownerCookie, { name: 'new' })
    expect(patch.statusCode).toBe(409)
    expect(patch.json().error).toBe('Cannot edit a theme while it is under review')
    const again = await send('POST', `/api/me/themes/${pending.id}/submit-public`)
    expect(again.statusCode).toBe(409)
    expect(again.json().error).toBe('Theme is already under review')
    const stored = await prisma.theme.findUniqueOrThrow({ where: { id: pending.id } })
    expect(stored).toMatchObject({ name: `${PREFIX}locked`, visibility: 'PENDING_REVIEW' })
  })

  it('lets a rejected theme be fixed and resubmitted, clearing the moderation note', async () => {
    const rejected = await seed(ownerId, `${PREFIX}rejected`, {
      visibility: 'REJECTED',
      moderationNote: 'Contrast is too low',
    })
    const edit = await send('PATCH', `/api/me/themes/${rejected.id}`, ownerCookie, {
      vars: { '--color-primary': '#000000' },
    })
    expect(edit.statusCode).toBe(200)
    expect(edit.json()).toMatchObject({
      visibility: 'REJECTED',
      moderationNote: 'Contrast is too low',
    })

    const resubmit = await send('POST', `/api/me/themes/${rejected.id}/submit-public`)
    expect(resubmit.statusCode).toBe(200)
    expect(resubmit.json()).toMatchObject({ visibility: 'PENDING_REVIEW', moderationNote: null })
    const stored = await prisma.theme.findUniqueOrThrow({ where: { id: rejected.id } })
    expect(stored).toMatchObject({ visibility: 'PENDING_REVIEW', moderationNote: null })
  })

  it('deletes my own theme with 204 and 404s afterwards', async () => {
    const theme = await create(`${PREFIX}delete`)
    const res = await send('DELETE', `/api/me/themes/${theme.id}`)
    expect(res.statusCode).toBe(204)
    expect(res.body).toBe('')
    expect(await prisma.theme.findUnique({ where: { id: theme.id } })).toBeNull()
    const again = await send('DELETE', `/api/me/themes/${theme.id}`)
    expect(again.statusCode).toBe(404)
    expect(again.json().error).toBe('Theme not found')
  })
})
