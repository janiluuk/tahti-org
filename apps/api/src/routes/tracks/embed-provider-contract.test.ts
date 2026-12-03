// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../server.js'
import { prisma } from '@tahti/db'
import { cleanupUsersByEmailPrefix, createTestArtist } from '../../test/helpers.js'

const PREFIX = 'embed-provider-contract-'

describe('track DTO embedProvider / embedUri contract', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let channelId: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}@example.com`,
      username: `${PREFIX}u`,
    })
    channelId = artist.channel!.id
  })

  afterAll(async () => {
    await prisma.sound.deleteMany({ where: { channelId } })
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('returns MIXCLOUD embed fields on GET /api/tracks/:id', async () => {
    const sound = await prisma.sound.create({
      data: {
        channelId,
        title: 'Mixcloud fixture',
        rawKey: `raw/${PREFIX}/mix.mp3`,
        status: 'READY',
        isPublic: true,
        source: 'MIXCLOUD_EMBED',
        embedProvider: 'MIXCLOUD',
        embedUri: '/dj/fixture-mix/',
      },
    })
    const res = await app.inject({ method: 'GET', url: `/api/tracks/${sound.id}` })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({
      embedProvider: 'MIXCLOUD',
      embedUri: '/dj/fixture-mix/',
    })
  })

  it('returns HEARTHIS embed fields on GET /api/tracks/:id', async () => {
    const sound = await prisma.sound.create({
      data: {
        channelId,
        title: 'Hearthis fixture',
        rawKey: `raw/${PREFIX}/ht.mp3`,
        status: 'READY',
        isPublic: true,
        source: 'HEARTHIS_EMBED',
        embedProvider: 'HEARTHIS',
        embedUri: '14624101',
      },
    })
    const res = await app.inject({ method: 'GET', url: `/api/tracks/${sound.id}` })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({
      embedProvider: 'HEARTHIS',
      embedUri: '14624101',
    })
  })
})
