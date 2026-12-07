// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createReadySound,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const PREFIX = 'me-notif-recent-'

describe('own notification read and recent sounds', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let cookie: string
  let otherCookie: string
  let userId: string
  let channelId: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const a = await createTestArtist(prisma, {
      email: `${PREFIX}a@example.com`,
      username: 'notif-rec-a',
    })
    const b = await createTestArtist(prisma, {
      email: `${PREFIX}b@example.com`,
      username: 'notif-rec-b',
    })
    userId = a.id
    channelId = a.channel!.id
    cookie = await sessionCookieFor(prisma, a.id)
    otherCookie = await sessionCookieFor(prisma, b.id)
  })

  afterAll(async () => {
    await prisma.notification.deleteMany({ where: { userId } })
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('marks one notification read, sticky ones too, and only for its owner', async () => {
    const plain = await prisma.notification.create({
      data: { userId, type: 'NEW_POST', title: 'Hello', sticky: false },
    })
    const sticky = await prisma.notification.create({
      data: { userId, type: 'NEW_POST', title: 'Pinned', sticky: true },
    })
    const read = (id: string, c = cookie) =>
      app.inject({
        method: 'PATCH',
        url: `/api/me/notifications/${id}/read`,
        headers: { cookie: c },
      })

    expect((await read(plain.id, otherCookie)).statusCode).toBe(404)
    expect(
      (await prisma.notification.findUniqueOrThrow({ where: { id: plain.id } })).readAt,
    ).toBeNull()

    expect((await read(plain.id)).statusCode).toBe(204)
    expect((await read(sticky.id)).statusCode).toBe(204)
    const rows = await prisma.notification.findMany({
      where: { id: { in: [plain.id, sticky.id] } },
    })
    expect(rows.every((n) => n.readAt !== null)).toBe(true)
    expect((await read('missing-id')).statusCode).toBe(404)
  })

  it('lists the two newest sounds for the dashboard', async () => {
    const first = await createReadySound(prisma, channelId, 'First')
    await prisma.sound.update({
      where: { id: first.id },
      data: { createdAt: new Date(Date.now() - 3000) },
    })
    const second = await createReadySound(prisma, channelId, 'Second')
    await prisma.sound.update({
      where: { id: second.id },
      data: { createdAt: new Date(Date.now() - 2000) },
    })
    await createReadySound(prisma, channelId, 'Third')
    const res = await app.inject({
      method: 'GET',
      url: '/api/me/sound/recent',
      headers: { cookie },
    })
    expect(res.statusCode).toBe(200)
    const items = res.json() as Array<{ title: string; createdAt: string }>
    expect(items.map((i) => i.title)).toEqual(['Third', 'Second'])
    expect(Number.isNaN(Date.parse(items[0]!.createdAt))).toBe(false)
  })
})
