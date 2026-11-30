// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { buildApp } from '../../server.js'
import { prisma } from '@tahti/db'
import {
  cleanupUsersByEmailPrefix,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'
import type { AdminAdoptionStats } from '@tahti/shared'

const PREFIX = 'admin-adoption-stats-'
const DAY_MS = 24 * 60 * 60 * 1000

describe('GET /api/admin/stats/adoption', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let boardCookie: string
  let memberCookie: string

  const stats = async (days = 30) => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/admin/stats/adoption?days=${days}`,
      headers: { cookie: boardCookie },
    })
    expect(res.statusCode).toBe(200)
    return res.json() as AdminAdoptionStats
  }

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const board = await createTestArtist(prisma, {
      email: `${PREFIX}board@example.com`,
      username: 'admin-adoption-stats-board',
      isBoard: true,
      isMember: true,
    })
    boardCookie = await sessionCookieFor(prisma, board.id)
    const member = await createTestArtist(prisma, {
      email: `${PREFIX}member@example.com`,
      username: 'admin-adoption-stats-member',
    })
    memberCookie = await sessionCookieFor(prisma, member.id)
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('is board-only', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/stats/adoption',
      headers: { cookie: memberCookie },
    })
    expect(res.statusCode).toBe(403)
  })

  it('counts registrations, uploads, verification and the first-upload funnel', async () => {
    const before = await stats()
    const registered = await createTestArtist(prisma, {
      email: `${PREFIX}new@example.com`,
      username: 'admin-adoption-stats-new',
      emailVerified: false,
    })
    const uploader = await createTestArtist(prisma, {
      email: `${PREFIX}uploader@example.com`,
      username: 'admin-adoption-stats-uploader',
    })
    const uploaderChannelId = uploader.channel!.id
    await prisma.sound.create({
      data: {
        channelId: uploaderChannelId,
        title: `${PREFIX}public`,
        status: 'READY',
        isPublic: true,
        source: 'UPLOAD',
      },
    })
    await prisma.sound.create({
      data: {
        channelId: uploaderChannelId,
        title: `${PREFIX}private`,
        status: 'ERROR',
        isPublic: false,
        source: 'UPLOAD',
      },
    })
    await prisma.sound.create({
      data: {
        channelId: uploaderChannelId,
        title: `${PREFIX}imported`,
        status: 'READY',
        source: 'SOUNDCLOUD',
      },
    })

    const after = await stats()
    expect(after.registrations.period - before.registrations.period).toBe(2)
    expect(after.registrations.last7d - before.registrations.last7d).toBe(2)
    expect(
      after.registrations.series.at(-1)!.count - before.registrations.series.at(-1)!.count,
    ).toBe(2)
    expect(after.uploads.period - before.uploads.period).toBe(2)
    expect(after.uploads.privateInPeriod - before.uploads.privateInPeriod).toBe(1)
    expect(after.uploads.failedInPeriod - before.uploads.failedInPeriod).toBe(1)
    expect(after.uploaders.newInPeriod - before.uploaders.newInPeriod).toBe(1)
    expect(after.uploaders.repeatInPeriod - before.uploaders.repeatInPeriod).toBe(1)
    expect(after.funnel.registered - before.funnel.registered).toBe(2)
    expect(after.funnel.verified - before.funnel.verified).toBe(1)
    expect(after.funnel.uploaded - before.funnel.uploaded).toBe(1)
    expect(after.funnel.published - before.funnel.published).toBe(1)
    expect(registered.id).toBeTruthy()
  })

  it('measures activation over users old enough to have had a week', async () => {
    const before = await stats()
    const old = new Date(Date.now() - 12 * DAY_MS)
    const quick = await createTestArtist(prisma, {
      email: `${PREFIX}quick@example.com`,
      username: 'admin-adoption-stats-quick',
    })
    await prisma.user.update({ where: { id: quick.id }, data: { createdAt: old } })
    await prisma.sound.create({
      data: {
        channelId: quick.channel!.id,
        title: `${PREFIX}quick-first`,
        source: 'UPLOAD',
        createdAt: new Date(old.getTime() + 2 * 60 * 60 * 1000),
      },
    })
    const slow = await createTestArtist(prisma, {
      email: `${PREFIX}slow@example.com`,
      username: 'admin-adoption-stats-slow',
    })
    await prisma.user.update({ where: { id: slow.id }, data: { createdAt: old } })
    await prisma.sound.create({
      data: {
        channelId: slow.channel!.id,
        title: `${PREFIX}slow-first`,
        source: 'UPLOAD',
        createdAt: new Date(old.getTime() + 9 * DAY_MS),
      },
    })

    const after = await stats()
    expect(after.activation.cohortSize - before.activation.cohortSize).toBe(2)
    expect(after.activation.uploadedWithin7d - before.activation.uploadedWithin7d).toBe(1)
    expect(after.activation.rate).not.toBeNull()
  })

  it('clamps the window to 7–90 days', async () => {
    expect((await stats(1)).days).toBe(7)
    expect((await stats(500)).days).toBe(90)
  })
})
