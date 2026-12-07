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

const PREFIX = 'admin-users-csv-'

describe('GET /api/admin/users/export.csv', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let boardCookie: string
  let artistCookie: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const board = await createTestArtist(prisma, {
      email: `${PREFIX}board@example.com`,
      username: 'users-csv-board',
      isBoard: true,
      isMember: true,
    })
    boardCookie = await sessionCookieFor(prisma, board.id)
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: 'users-csv-artist',
      displayName: '=HYPERLINK("http://evil.example","open")',
      tier: 'STUDIO',
    })
    artistCookie = await sessionCookieFor(prisma, artist.id)
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('is for the board only', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/users/export.csv',
      headers: { cookie: artistCookie },
    })
    expect(res.statusCode).toBe(403)
  })

  it('downloads a filtered CSV with formula-looking names neutralised', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/users/export.csv?tier=STUDIO',
      headers: { cookie: boardCookie },
    })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toContain('text/csv')
    expect(res.headers['content-disposition']).toMatch(
      /attachment; filename="tahti-users-\d{4}-\d{2}-\d{2}\.csv"/,
    )
    const lines = res.body.split('\n')
    expect(lines[0]).toBe(
      'memberNumber,displayName,email,username,tier,isMember,isBoard,channelState,memberSince,engagementUnitsYtd,suspendedAt',
    )
    const row = lines.find((l) => l.includes('users-csv-artist'))
    expect(row).toBeDefined()
    expect(row).toContain('"\'=HYPERLINK(""http://evil.example"",""open"")"')
    expect(lines.some((l) => l.includes('users-csv-board'))).toBe(false)
  })
})
