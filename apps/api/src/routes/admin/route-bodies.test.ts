// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'

vi.mock('../../lib/minio.js', () => ({
  presignedGetUrl: vi.fn(async (key: string) => `https://minio.test/${key}`),
  presignedPutUrl: vi.fn(async (key: string) => `https://minio.test/put/${key}`),
  objectExists: vi.fn(async () => true),
}))

import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const PREFIX = 'route-bodies-'

describe('routes that read a request body', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let boardCookie: string
  let artistCookie: string
  let artistId: string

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
    boardCookie = await sessionCookieFor(prisma, board.id)
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: `${PREFIX}artist`,
    })
    artistId = artist.id
    artistCookie = await sessionCookieFor(prisma, artist.id)
  })

  afterAll(async () => {
    await prisma.stashFile.deleteMany({ where: { userId: artistId } })
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  const boardCalls: Array<[string, string, string]> = [
    ['POST', '/api/admin/tahti-radio/items', 'soundId required'],
    ['PUT', '/api/admin/tahti-radio/reorder', 'itemIds array required'],
    ['PATCH', '/api/admin/tahti-radio/items/x/reorder', 'position required'],
    ['POST', '/api/admin/tahti-selects/items', 'soundId required'],
    ['PUT', '/api/admin/tahti-selects/reorder', 'itemIds array required'],
    ['PATCH', '/api/admin/tahti-selects/items/x/reorder', 'position required'],
    ['POST', '/api/admin/tahti-selects/generate', 'mode must be add or replace'],
  ]

  it.each(boardCalls)('%s %s without a body answers 400', async (method, url, error) => {
    const res = await app.inject({
      method: method as 'POST',
      url,
      headers: { cookie: boardCookie },
    })
    expect(res.statusCode).toBe(400)
    expect(res.json()).toEqual({ error })
  })

  it('rejects a reorder list that holds a non-string id', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/admin/tahti-selects/reorder',
      headers: { cookie: boardCookie },
      payload: { itemIds: ['a', 2] },
    })
    expect(res.statusCode).toBe(400)
  })

  it('answers 404 for a board file patch on a missing file without a body', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/admin/files/missing',
      headers: { cookie: boardCookie },
    })
    expect(res.statusCode).toBe(404)
  })

  it('answers 400 for a stash upload without a body', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/stash/prepare',
      headers: { cookie: artistCookie },
    })
    expect(res.statusCode).toBe(400)
    expect(res.json()).toEqual({ error: 'filename and contentType required' })
  })

  it('answers 400 when a stash file size is not a whole number', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/stash',
      headers: { cookie: artistCookie },
      payload: {
        objectKey: `stash/${artistId}/a.wav`,
        filename: 'a.wav',
        contentType: 'audio/wav',
        sizeBytes: 'big',
      },
    })
    expect(res.statusCode).toBe(400)
  })

  it('registers a stash file with a valid body', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/stash',
      headers: { cookie: artistCookie },
      payload: {
        objectKey: `stash/${artistId}/b.wav`,
        filename: 'b.wav',
        contentType: 'audio/wav',
        sizeBytes: 1024,
      },
    })
    expect(res.statusCode).toBe(201)
  })

  it('signs out without a body', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: artistCookie },
    })
    expect(res.statusCode).toBe(200)
  })
})
