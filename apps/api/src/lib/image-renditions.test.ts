// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { beforeEach, describe, expect, it, vi } from 'vitest'

const objects = vi.hoisted(() => new Map<string, Buffer>())

vi.mock('./minio.js', () => ({
  headObjectSize: async (key: string) => objects.get(key)?.length ?? null,
  getObjectBuffer: async (key: string) => objects.get(key)!,
  putObjectBuffer: async (key: string, body: Buffer) => {
    objects.set(key, body)
  },
}))
vi.mock('./user-media-store.js', () => ({
  deleteUserMediaObject: async (key: string) => {
    objects.delete(key)
  },
}))

const { deleteImageRenditions, processStoredImage, storeFetchedImage } =
  await import('./image-renditions.js')

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
const RENDITIONS = ['a.png.w256.webp', 'a.png.w384.webp', 'a.png.w640.webp', 'a.png.w1280.webp']

describe('processStoredImage', () => {
  beforeEach(() => objects.clear())

  it('writes renditions next to a valid upload', async () => {
    objects.set('a.png', ONE_PIXEL_PNG)
    expect(await processStoredImage('a.png')).toEqual({ ok: true })
    expect([...objects.keys()].sort()).toEqual(['a.png', ...RENDITIONS].sort())
  })

  it('rejects a missing upload', async () => {
    expect(await processStoredImage('gone.png')).toMatchObject({ ok: false, status: 400 })
  })

  it('deletes a file that is not an image', async () => {
    objects.set('a.png', Buffer.from('<script>alert(1)</script>'))
    expect(await processStoredImage('a.png')).toMatchObject({ ok: false, status: 415 })
    expect(objects.has('a.png')).toBe(false)
  })

  it('removes renditions with the original', async () => {
    objects.set('a.png', ONE_PIXEL_PNG)
    await processStoredImage('a.png')
    await deleteImageRenditions('a.png')
    expect([...objects.keys()]).toEqual(['a.png'])
  })
})

describe('storeFetchedImage', () => {
  beforeEach(() => objects.clear())

  it('stores the image and its renditions', async () => {
    expect(await storeFetchedImage('a.png', ONE_PIXEL_PNG, 'image/png')).toEqual({ ok: true })
    expect(objects.size).toBe(5)
  })

  it('stores nothing when the bytes are not an image', async () => {
    expect(await storeFetchedImage('a.png', Buffer.from('nope'), 'image/png')).toMatchObject({
      ok: false,
      status: 415,
    })
    expect(objects.size).toBe(0)
  })
})
