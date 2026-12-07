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

const PREFIX = 'admin-ai-dj-'

describe('Admin → AI DJ', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let board: string
  let artist: string
  let channelId: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await prisma.aiDjSettings.deleteMany({ where: { id: 'global' } })
    const boardUser = await createTestArtist(prisma, {
      email: `${PREFIX}board@example.com`,
      username: `${PREFIX}board`,
      isBoard: true,
      isMember: true,
    })
    const artistUser = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: `${PREFIX}artist`,
    })
    channelId = artistUser.channel!.id
    board = await sessionCookieFor(prisma, boardUser.id)
    artist = await sessionCookieFor(prisma, artistUser.id)
  })

  afterAll(async () => {
    await prisma.aiDjSegment.deleteMany({ where: { channelId } })
    await prisma.aiDjPromptTemplate.deleteMany({})
    await prisma.aiDjSettings.deleteMany({ where: { id: 'global' } })
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('is board only', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/ai-dj/settings',
      headers: { cookie: artist },
    })
    expect(res.statusCode).toBe(403)
  })

  it('starts switched off and can be switched on for Tahti stations only', async () => {
    const initial = await app.inject({
      method: 'GET',
      url: '/api/admin/ai-dj/settings',
      headers: { cookie: board },
    })
    expect(initial.json()).toMatchObject({ enabled: false, requireReview: true, chattiness: 1 })

    const bad = await app.inject({
      method: 'PATCH',
      url: '/api/admin/ai-dj/settings',
      headers: { cookie: board },
      payload: { stationSlugs: [`${PREFIX}artist`] },
    })
    expect(bad.statusCode).toBe(400)

    const on = await app.inject({
      method: 'PATCH',
      url: '/api/admin/ai-dj/settings',
      headers: { cookie: board },
      payload: {
        enabled: true,
        chattiness: 0,
        stationSlugs: ['tahti-selects'],
        languages: ['en', 'fi'],
      },
    })
    expect(on.statusCode).toBe(200)
    expect(on.json()).toMatchObject({
      enabled: true,
      chattiness: 0,
      stationSlugs: ['tahti-selects'],
      languages: ['en', 'fi'],
    })
  })

  it('approves and rejects segments, and never approves one that failed its checks', async () => {
    const make = (status: 'PENDING_REVIEW' | 'FAILED') =>
      prisma.aiDjSegment.create({
        data: {
          channelId,
          kind: 'STATION_ID',
          text: 'Hello',
          facts: { station: 'Test' },
          status,
          expiresAt: new Date(Date.now() + 60_000),
        },
      })
    const pending = await make('PENDING_REVIEW')
    const failed = await make('FAILED')

    const list = await app.inject({
      method: 'GET',
      url: '/api/admin/ai-dj/segments?status=PENDING_REVIEW',
      headers: { cookie: board },
    })
    expect(list.statusCode).toBe(200)
    expect(list.json().segments.map((s: { id: string }) => s.id)).toContain(pending.id)
    expect(list.json().counts.FAILED).toBeGreaterThanOrEqual(1)

    const approve = await app.inject({
      method: 'POST',
      url: `/api/admin/ai-dj/segments/${pending.id}/review`,
      headers: { cookie: board },
      payload: { decision: 'approve' },
    })
    expect(approve.json()).toMatchObject({ status: 'APPROVED', channelSlug: `${PREFIX}artist` })

    const blocked = await app.inject({
      method: 'POST',
      url: `/api/admin/ai-dj/segments/${failed.id}/review`,
      headers: { cookie: board },
      payload: { decision: 'approve' },
    })
    expect(blocked.statusCode).toBe(409)

    const reject = await app.inject({
      method: 'POST',
      url: `/api/admin/ai-dj/segments/${failed.id}/review`,
      headers: { cookie: board },
      payload: { decision: 'reject', reason: 'Wrong venue' },
    })
    expect(reject.json()).toMatchObject({ status: 'REJECTED', rejectReason: 'Wrong venue' })
  })

  it('edits a prompt template without a deploy and resets it to the default', async () => {
    const put = await app.inject({
      method: 'PUT',
      url: '/api/admin/ai-dj/templates/STATION_ID/en',
      headers: { cookie: board },
      payload: { body: 'Say the station name and thank listeners. Facts: {facts}', tone: 'Calm' },
    })
    expect(put.statusCode).toBe(204)
    const missingFacts = await app.inject({
      method: 'PUT',
      url: '/api/admin/ai-dj/templates/STATION_ID/en',
      headers: { cookie: board },
      payload: { body: 'Say the station name and thank everyone listening.' },
    })
    expect(missingFacts.statusCode).toBe(400)

    const list = async () =>
      (
        await app.inject({
          method: 'GET',
          url: '/api/admin/ai-dj/templates',
          headers: { cookie: board },
        })
      ).json().templates as { kind: string; language: string; tone: string; isDefault: boolean }[]
    const edited = (await list()).find((t) => t.kind === 'STATION_ID' && t.language === 'en')
    expect(edited).toMatchObject({ isDefault: false, tone: 'Calm' })

    await app.inject({
      method: 'DELETE',
      url: '/api/admin/ai-dj/templates/STATION_ID/en',
      headers: { cookie: board },
    })
    const reset = (await list()).find((t) => t.kind === 'STATION_ID' && t.language === 'en')
    expect(reset?.isDefault).toBe(true)
  })
})
