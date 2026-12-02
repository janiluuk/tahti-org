// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import { publicMediaUrl } from '../../lib/public-media-url.js'
import {
  cleanupUsersByEmailPrefix,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const objects = vi.hoisted(() => new Map<string, Buffer>())

vi.mock('../../lib/minio.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/minio.js')>()),
  headObjectSize: async (key: string) => objects.get(key)?.length ?? null,
  getObjectBuffer: async (key: string) => objects.get(key)!,
  putObjectBuffer: async (key: string, body: Buffer) => {
    objects.set(key, body)
  },
}))
vi.mock('../../lib/user-media-store.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/user-media-store.js')>()),
  deleteUserMediaObject: async (key: string) => {
    objects.delete(key)
  },
}))

const PREFIX = 'image-originals-test-'
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

describe('image originals', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let cookie: string
  let otherCookie: string
  const username = 'image-originals-artist'
  const imageKey = `releases/${username}/r1/artwork-abc.webp`

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username,
      tier: 'ARTIST',
    })
    const other = await createTestArtist(prisma, {
      email: `${PREFIX}other@example.com`,
      username: 'image-originals-other',
      tier: 'ARTIST',
    })
    cookie = await sessionCookieFor(prisma, artist.id)
    otherCookie = await sessionCookieFor(prisma, other.id)
    objects.set(imageKey, Buffer.from('cropped'))
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('stores the original, fits the crop to it and finds it by image URL', async () => {
    const prep = await app.inject({
      method: 'POST',
      url: '/api/me/image-originals/prepare',
      headers: { cookie },
      payload: { contentType: 'image/png', size: 1000 },
    })
    expect(prep.statusCode).toBe(200)
    const { originalKey } = prep.json()
    expect(originalKey).toMatch(new RegExp(`^originals/${username}/.+\\.png$`))

    objects.set(originalKey, ONE_PIXEL_PNG)
    const save = await app.inject({
      method: 'POST',
      url: '/api/me/image-originals',
      headers: { cookie },
      payload: { imageKey, originalKey, crop: { x: 0, y: 0, width: 5, height: 5 } },
    })
    expect(save.statusCode).toBe(200)
    expect(save.json().crop).toEqual({ x: 0, y: 0, width: 1, height: 1 })

    const found = await app.inject({
      method: 'GET',
      url: `/api/me/image-originals?imageUrl=${encodeURIComponent(
        `https://cdn.example/${imageKey}?X-Amz-Signature=x`,
      )}`,
      headers: { cookie },
    })
    expect(found.statusCode).toBe(200)
    expect(found.json()).toMatchObject({
      originalKey,
      crop: { x: 0, y: 0, width: 1, height: 1 },
    })
    expect(found.json().originalUrl).toContain(originalKey)

    const notTheirs = await app.inject({
      method: 'GET',
      url: `/api/me/image-originals?imageUrl=${encodeURIComponent(`https://cdn.example/${imageKey}`)}`,
      headers: { cookie: otherCookie },
    })
    expect(notTheirs.statusCode).toBe(404)
  })

  it('keeps a re-crop on the stored original without processing it again', async () => {
    const row = await prisma.imageOriginal.findUniqueOrThrow({ where: { imageKey } })
    const before = objects.get(row.originalKey)
    const nextKey = `releases/${username}/r1/artwork-def.webp`
    objects.set(nextKey, Buffer.from('recropped'))
    const save = await app.inject({
      method: 'POST',
      url: '/api/me/image-originals',
      headers: { cookie },
      payload: {
        imageKey: nextKey,
        originalKey: row.originalKey,
        crop: { x: 10, y: 20, width: 300, height: 300 },
      },
    })
    expect(save.statusCode).toBe(200)
    expect(save.json().crop).toEqual({ x: 10, y: 20, width: 300, height: 300 })
    expect(objects.get(row.originalKey)).toBe(before)
  })

  it('keeps the original of a post image and finds it by its public URL', async () => {
    const row = await prisma.imageOriginal.findUniqueOrThrow({ where: { imageKey } })
    const postImageKey = `posts/${username}/post1/image-abc12345.webp`
    objects.set(postImageKey, Buffer.from('post crop'))
    const save = await app.inject({
      method: 'POST',
      url: '/api/me/image-originals',
      headers: { cookie },
      payload: {
        imageKey: postImageKey,
        originalKey: row.originalKey,
        crop: { x: 0, y: 0, width: 1, height: 1 },
      },
    })
    expect(save.statusCode).toBe(200)

    const postImageUrl = publicMediaUrl(postImageKey)
    expect(postImageUrl).toBeTruthy()
    const found = await app.inject({
      method: 'GET',
      url: `/api/me/image-originals?imageUrl=${encodeURIComponent(postImageUrl!)}`,
      headers: { cookie },
    })
    expect(found.statusCode).toBe(200)
    expect(found.json().originalKey).toBe(row.originalKey)
  })

  it("refuses another user's image or original", async () => {
    const row = await prisma.imageOriginal.findUniqueOrThrow({ where: { imageKey } })
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/image-originals',
      headers: { cookie: otherCookie },
      payload: {
        imageKey,
        originalKey: row.originalKey,
        crop: { x: 0, y: 0, width: 1, height: 1 },
      },
    })
    expect(res.statusCode).toBe(403)
  })

  it('deletes an upload that is not an image', async () => {
    const originalKey = `originals/${username}/junk.png`
    objects.set(originalKey, Buffer.from('not an image'))
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/image-originals',
      headers: { cookie },
      payload: { imageKey, originalKey, crop: { x: 0, y: 0, width: 1, height: 1 } },
    })
    expect(res.statusCode).toBe(415)
    expect(objects.has(originalKey)).toBe(false)
  })
})
