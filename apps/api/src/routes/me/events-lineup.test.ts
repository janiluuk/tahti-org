// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const PREFIX = 'events-lineup-'

describe('artist event lineup', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let cookie = ''

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const host = await createTestArtist(prisma, {
      email: `${PREFIX}host@example.com`,
      username: `${PREFIX}host`,
    })
    await createTestArtist(prisma, {
      email: `${PREFIX}aurora@example.com`,
      username: `${PREFIX}aurora`,
      displayName: 'Aurora Lineup Drift',
    })
    await createTestArtist(prisma, {
      email: `${PREFIX}twin1@example.com`,
      username: `${PREFIX}twin1`,
      displayName: 'Lineup Twin',
    })
    await createTestArtist(prisma, {
      email: `${PREFIX}twin2@example.com`,
      username: `${PREFIX}twin2`,
      displayName: 'Lineup Twin',
    })
    cookie = await sessionCookieFor(prisma, host.id)
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  const post = (lineup: unknown) =>
    app.inject({
      method: 'POST',
      url: '/api/me/events',
      headers: { cookie },
      payload: {
        title: `${PREFIX}night`,
        place: 'Kaiku',
        location: 'Helsinki',
        startAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
        lineup,
      },
    })

  it('links a name to its one Tahti artist and keeps outside links and ambiguous names plain', async () => {
    const res = await post([
      { name: 'aurora lineup drift' },
      { name: 'Guest From Afar', url: 'https://guest.example/band' },
      { name: 'Lineup Twin' },
    ])
    expect(res.statusCode).toBe(201)
    expect(res.json().lineup).toEqual([
      { name: 'aurora lineup drift', url: null, username: `${PREFIX}aurora` },
      { name: 'Guest From Afar', url: 'https://guest.example/band', username: null },
      { name: 'Lineup Twin', url: null, username: null },
    ])
    const id = res.json().id as string
    const updated = await app.inject({
      method: 'PATCH',
      url: `/api/me/events/${id}`,
      headers: { cookie },
      payload: { lineup: [{ name: `${PREFIX}aurora` }] },
    })
    expect(updated.json().lineup).toEqual([
      { name: `${PREFIX}aurora`, url: null, username: `${PREFIX}aurora` },
    ])
  })

  it('rejects email addresses as names and non-http links', async () => {
    expect((await post([{ name: 'someone@example.com' }])).statusCode).toBe(400)
    expect((await post([{ name: 'Band', url: 'javascript:alert(1)' }])).statusCode).toBe(400)
  })
})
