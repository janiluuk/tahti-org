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

const PREFIX = 'col-order-text-'

describe('collection profile order and text layer', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let cookie: string
  let otherCookie: string
  let userId: string
  let otherId: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const a = await createTestArtist(prisma, {
      email: `${PREFIX}a@example.com`,
      username: 'col-ord-a',
    })
    const b = await createTestArtist(prisma, {
      email: `${PREFIX}b@example.com`,
      username: 'col-ord-b',
    })
    userId = a.id
    otherId = b.id
    cookie = await sessionCookieFor(prisma, a.id)
    otherCookie = await sessionCookieFor(prisma, b.id)
    for (const slug of ['col-ord-x', 'col-ord-y', 'col-ord-z']) {
      await prisma.collection.create({ data: { userId, slug, name: slug } })
    }
    await prisma.collection.create({
      data: { userId: otherId, slug: 'col-ord-foreign', name: 'Foreign' },
    })
  })

  afterAll(async () => {
    await prisma.collection.deleteMany({ where: { userId: { in: [userId, otherId] } } })
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('stores the profile order of own collections and ignores others’ slugs', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/me/collections/reorder',
      headers: { cookie },
      payload: { slugs: ['col-ord-z', 'col-ord-foreign', 'col-ord-x', 'col-ord-y'] },
    })
    expect(res.statusCode).toBe(204)
    const rows = await prisma.collection.findMany({
      where: { userId },
      orderBy: { publicProfileOrder: 'asc' },
      select: { slug: true, publicProfileOrder: true },
    })
    expect(rows.map((r) => r.slug)).toEqual(['col-ord-z', 'col-ord-x', 'col-ord-y'])
    const foreign = await prisma.collection.findUniqueOrThrow({
      where: { slug: 'col-ord-foreign' },
    })
    expect(foreign.publicProfileOrder).not.toBe(1)
  })

  it('reads and edits the text layer, needing text while an effect is on', async () => {
    const url = '/api/me/collections/col-ord-x/text-layer'
    const get = await app.inject({ method: 'GET', url, headers: { cookie } })
    expect(get.statusCode).toBe(200)
    expect(get.json()).toMatchObject({ textLayerMode: 'NONE' })

    const patch = (payload: object, c = cookie) =>
      app.inject({ method: 'PATCH', url, headers: { cookie: c }, payload })
    expect((await patch({})).statusCode).toBe(400)
    expect((await patch({ textLayerMode: 'GRADIENT_SHIMMER' })).statusCode).toBe(400)
    const on = await patch({ textLayerMode: 'GRADIENT_SHIMMER', textLayerText: '  Late night  ' })
    expect(on.statusCode).toBe(200)
    expect(on.json()).toMatchObject({
      textLayerMode: 'GRADIENT_SHIMMER',
      textLayerText: 'Late night',
    })
    expect((await patch({ textLayerText: '' })).statusCode).toBe(400)
    expect((await patch({ textLayerMode: 'NONE', textLayerText: '' })).statusCode).toBe(200)

    expect((await patch({ textLayerMode: 'NONE' }, otherCookie)).statusCode).toBe(404)
    expect(
      (await app.inject({ method: 'GET', url, headers: { cookie: otherCookie } })).statusCode,
    ).toBe(404)
  })
})
