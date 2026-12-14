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

const PREFIX = 'studio-resp-'

describe('studio responses keep their fields', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let cookie: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: 'studio-resp',
      displayName: 'Studio Resp',
    })
    cookie = await sessionCookieFor(prisma, artist.id)
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie } })

  it('returns no pending email change', async () => {
    const res = await get('/api/me/email')
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ pending: null })
  })

  it('returns the stream overlay', async () => {
    const res = await get('/api/me/channel/stream-overlay')
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({
      streamOverlayTitle: null,
      streamOverlayShowTitle: false,
      streamOverlayVisualPreset: 'MINIMAL',
    })
  })

  it('returns every channel visual field', async () => {
    const res = await get('/api/me/channel/visual')
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.visualPreset).toBe('MINIMAL')
    expect(Object.keys(body).length).toBeGreaterThan(5)
  })

  it('returns recent broadcasts and venues', async () => {
    const broadcasts = await get('/api/me/broadcasts/recent')
    expect(broadcasts.statusCode).toBe(200)
    expect(broadcasts.json()).toEqual({ broadcasts: [] })
    const venues = await get('/api/me/venues')
    expect(venues.statusCode).toBe(200)
    expect(venues.json()).toEqual([])
  })

  it('returns the whole data export', async () => {
    const res = await get('/api/me/data-export.json')
    expect(res.statusCode).toBe(200)
    expect(Object.keys(res.json()).length).toBeGreaterThan(1)
  })
})
