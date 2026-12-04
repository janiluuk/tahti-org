// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../server.js'
import { prisma } from '@tahti/db'
import {
  cleanupUsersByEmailPrefix,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const PREFIX = 'pattern-fraud-appeal-'

describe('pattern fraud appeals', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let artistCookie: string
  let boardCookie: string
  let artistId: string
  let channelId: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await prisma.patternFraudAppeal.deleteMany({
      where: { artist: { email: { startsWith: PREFIX } } },
    })
    await cleanupUsersByEmailPrefix(prisma, PREFIX)

    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: `${PREFIX}artist`,
    })
    artistId = artist.id
    channelId = artist.channel!.id
    artistCookie = await sessionCookieFor(prisma, artistId)

    const board = await createTestArtist(prisma, {
      email: `${PREFIX}board@example.com`,
      username: `${PREFIX}board`,
      isMember: true,
      isBoard: true,
    })
    boardCookie = await sessionCookieFor(prisma, board.id)
  })

  afterAll(async () => {
    await prisma.patternFraudAppeal.deleteMany({
      where: { artist: { email: { startsWith: PREFIX } } },
    })
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('lets an artist create and list an appeal; board lists and resolves', async () => {
    const create = await app.inject({
      method: 'POST',
      url: '/api/me/pattern-fraud-appeals',
      headers: { cookie: artistCookie },
      payload: { code: 'BATCH_ACCOUNTS', body: 'These downloads were from a festival booth.' },
    })
    expect(create.statusCode).toBe(201)
    const created = create.json()
    expect(created).toMatchObject({
      code: 'BATCH_ACCOUNTS',
      status: 'OPEN',
      channelId,
    })

    const dup = await app.inject({
      method: 'POST',
      url: '/api/me/pattern-fraud-appeals',
      headers: { cookie: artistCookie },
      payload: { code: 'BATCH_ACCOUNTS', body: 'again' },
    })
    expect(dup.statusCode).toBe(409)

    const mine = await app.inject({
      method: 'GET',
      url: '/api/me/pattern-fraud-appeals',
      headers: { cookie: artistCookie },
    })
    expect(mine.statusCode).toBe(200)
    expect(mine.json().appeals).toHaveLength(1)

    const boardList = await app.inject({
      method: 'GET',
      url: '/api/admin/pattern-fraud-appeals',
      headers: { cookie: boardCookie },
    })
    expect(boardList.statusCode).toBe(200)
    expect(boardList.json().appeals.some((a: { id: string }) => a.id === created.id)).toBe(true)

    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/admin/pattern-fraud-appeals/${created.id}`,
      headers: { cookie: boardCookie },
      payload: { status: 'DISMISSED', resolutionNote: 'Looks legitimate' },
    })
    expect(patch.statusCode).toBe(200)
    expect(patch.json()).toMatchObject({ status: 'DISMISSED', resolutionNote: 'Looks legitimate' })
  })

  it('tells the board about a new appeal and the artist about the decision, once', async () => {
    const board = await prisma.user.findFirstOrThrow({ where: { username: `${PREFIX}board` } })
    const notices = (userId: string, type: string) =>
      prisma.notification.findMany({ where: { userId, type: type as never } })
    await prisma.notification.deleteMany({ where: { userId: { in: [board.id, artistId] } } })

    const create = await app.inject({
      method: 'POST',
      url: '/api/me/pattern-fraud-appeals',
      headers: { cookie: artistCookie },
      payload: { code: 'EVEN_INTERVALS', body: 'A radio show sent people to download.' },
    })
    expect(create.statusCode).toBe(201)
    const filed = await notices(board.id, 'PATTERN_FRAUD_APPEAL_FILED')
    expect(filed).toHaveLength(1)
    expect(filed[0]).toMatchObject({
      url: '/admin/moderation?queue=appeals',
      title: `Appeal against a download flag: @${(await prisma.channel.findUniqueOrThrow({ where: { id: channelId } })).slug}`,
    })
    expect(await notices(artistId, 'PATTERN_FRAUD_APPEAL_FILED')).toHaveLength(0)

    const id = create.json().id as string
    const reviewing = await app.inject({
      method: 'PATCH',
      url: `/api/admin/pattern-fraud-appeals/${id}`,
      headers: { cookie: boardCookie },
      payload: { status: 'REVIEWING' },
    })
    expect(reviewing.statusCode).toBe(200)
    expect(await notices(artistId, 'PATTERN_FRAUD_APPEAL_RESOLVED')).toHaveLength(0)

    for (const resolutionNote of ['Units restored.', 'Units restored, note fixed.']) {
      const res = await app.inject({
        method: 'PATCH',
        url: `/api/admin/pattern-fraud-appeals/${id}`,
        headers: { cookie: boardCookie },
        payload: { status: 'ACTIONED', resolutionNote },
      })
      expect(res.statusCode).toBe(200)
    }
    const resolved = await notices(artistId, 'PATTERN_FRAUD_APPEAL_RESOLVED')
    expect(resolved).toHaveLength(1)
    expect(resolved[0]).toMatchObject({
      title: 'Your appeal was upheld',
      body: 'Units restored.',
      url: '/studio/appeals',
    })
  })
})
