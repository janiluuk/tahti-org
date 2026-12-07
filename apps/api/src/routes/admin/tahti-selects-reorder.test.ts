// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '@tahti/db'
import { TAHTI_SELECTS_SLUG } from '@tahti/shared'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createReadySound,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const PREFIX = 'admin-selects-reorder-'

describe('Tahti Selects rotation order', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let boardCookie: string
  let memberCookie: string
  let channelId: string
  const ours: string[] = []

  const rotation = async () =>
    (
      await prisma.curatedRotationItem.findMany({
        where: { channelId },
        orderBy: { position: 'asc' },
        select: { id: true },
      })
    ).map((item) => item.id)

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
    })
    boardCookie = await sessionCookieFor(prisma, board.id)
    memberCookie = await sessionCookieFor(prisma, member.id)
    const existing = await prisma.channel.findUnique({
      where: { slug: TAHTI_SELECTS_SLUG },
      select: { id: true },
    })
    channelId =
      existing?.id ??
      (
        await createTestArtist(prisma, {
          email: `${PREFIX}selects@example.com`,
          username: TAHTI_SELECTS_SLUG,
        })
      ).channel!.id
    for (const [index, title] of ['one', 'two', 'three'].entries()) {
      const sound = await createReadySound(prisma, member.channel!.id, `${PREFIX}${title}`)
      const item = await prisma.curatedRotationItem.create({
        data: { channelId, soundId: sound.id, position: 20_000 + index, addedById: board.id },
      })
      ours.push(item.id)
    }
  })

  afterAll(async () => {
    await prisma.curatedRotationItem.deleteMany({ where: { id: { in: ours } } })
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('is for board members only', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/admin/tahti-selects/reorder',
      headers: { cookie: memberCookie },
      payload: { itemIds: [] },
    })
    expect(res.statusCode).toBe(403)
  })

  it('saves a full new order and rejects a list that is not the rotation', async () => {
    const reversed = [...(await rotation())].reverse()
    const ok = await app.inject({
      method: 'PUT',
      url: '/api/admin/tahti-selects/reorder',
      headers: { cookie: boardCookie },
      payload: { itemIds: reversed },
    })
    expect(ok.statusCode).toBe(200)
    expect(await rotation()).toEqual(reversed)

    const partial = await app.inject({
      method: 'PUT',
      url: '/api/admin/tahti-selects/reorder',
      headers: { cookie: boardCookie },
      payload: { itemIds: reversed.slice(1) },
    })
    expect(partial.statusCode).toBe(400)
    const notStrings = await app.inject({
      method: 'PUT',
      url: '/api/admin/tahti-selects/reorder',
      headers: { cookie: boardCookie },
      payload: { itemIds: [1, 2] },
    })
    expect(notStrings.statusCode).toBe(400)
  })

  it('moves one item to a position, clamping past the end', async () => {
    const [first] = ours
    const toTop = await app.inject({
      method: 'PATCH',
      url: `/api/admin/tahti-selects/items/${first}/reorder`,
      headers: { cookie: boardCookie },
      payload: { position: 0 },
    })
    expect(toTop.statusCode).toBe(200)
    expect((await rotation())[0]).toBe(first)

    await app.inject({
      method: 'PATCH',
      url: `/api/admin/tahti-selects/items/${first}/reorder`,
      headers: { cookie: boardCookie },
      payload: { position: 9_999 },
    })
    expect((await rotation()).at(-1)).toBe(first)

    const bad = await app.inject({
      method: 'PATCH',
      url: `/api/admin/tahti-selects/items/${first}/reorder`,
      headers: { cookie: boardCookie },
      payload: { position: -1 },
    })
    expect(bad.statusCode).toBe(400)
    const missing = await app.inject({
      method: 'PATCH',
      url: '/api/admin/tahti-selects/items/nope/reorder',
      headers: { cookie: boardCookie },
      payload: { position: 0 },
    })
    expect(missing.statusCode).toBe(404)
  })
})
