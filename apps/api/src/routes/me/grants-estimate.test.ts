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

const PREFIX = 'grants-estimate-route-'

describe('GET /api/me/grants/estimate', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let cookie: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: `${PREFIX}artist`,
    })
    cookie = await sessionCookieFor(prisma, artist.id)
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('needs a session', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/me/grants/estimate' })
    expect(res.statusCode).toBe(401)
  })

  it('gives a new artist this year with no units, no estimate and not yet eligible', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/me/grants/estimate',
      headers: { cookie },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({
      year: new Date().getFullYear(),
      estimateCents: 0,
      units: 0,
      eligible: false,
      freeDownloads: 0,
      paidDownloads: 0,
      fanSubEuros: 0,
    })
  })
})
