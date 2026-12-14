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

const PREFIX = 'channel-look-resp-'

describe('channel gallery and text layer responses', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let cookie: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: 'channel-look-resp',
      displayName: 'Channel Look',
    })
    cookie = await sessionCookieFor(prisma, artist.id)
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('returns the gallery settings', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/me/channel/gallery',
      headers: { cookie },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({
      galleryMode: 'NONE',
      slideshowImages: [],
      videoBackgroundUrl: null,
    })
  })

  it('returns the text layer after a change', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/me/channel/text-layer',
      headers: { cookie },
      payload: {
        textLayerMode: 'COSMIC_NEON',
        textLayerText: 'Live tonight',
        textLayerAlign: 'CENTER',
      },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({
      textLayerMode: 'COSMIC_NEON',
      textLayerText: 'Live tonight',
      textLayerAlign: 'CENTER',
    })
    const get = await app.inject({
      method: 'GET',
      url: '/api/me/channel/text-layer',
      headers: { cookie },
    })
    expect(get.json()).toMatchObject({ textLayerText: 'Live tonight' })
  })
})
