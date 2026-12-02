// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import { config } from '../config.js'
import { imageKeyFromUrl, ownsImageKey, placeCrop } from './image-originals.js'

describe('ownsImageKey', () => {
  it('accepts keys under the owner username', () => {
    expect(ownsImageKey('aino', 'releases/aino/r1/artwork-a.jpg')).toBe(true)
    expect(ownsImageKey('aino', 'avatars/aino/backdrop-a.png')).toBe(true)
  })

  it("refuses someone else's key, unknown prefixes and traversal", () => {
    expect(ownsImageKey('aino', 'releases/eero/r1/artwork-a.jpg')).toBe(false)
    expect(ownsImageKey('aino', 'stash/aino/a.jpg')).toBe(false)
    expect(ownsImageKey('aino', 'releases/aino')).toBe(false)
    expect(ownsImageKey('aino', 'releases/aino/../eero/a.jpg')).toBe(false)
  })
})

describe('imageKeyFromUrl', () => {
  it('reads public, CDN and presigned URLs', () => {
    expect(imageKeyFromUrl(`https://s3.example/${config.minio.bucket}/media/aino/a.jpg`)).toBe(
      'media/aino/a.jpg',
    )
    expect(imageKeyFromUrl('https://cdn.example/media/aino/a%20b.jpg')).toBe('media/aino/a b.jpg')
    expect(imageKeyFromUrl('https://cdn.example/media/aino/a.jpg?X-Amz-Signature=1')).toBe(
      'media/aino/a.jpg',
    )
    expect(imageKeyFromUrl('not a url')).toBeNull()
  })
})

describe('placeCrop', () => {
  it('scales the crop and keeps it inside the image', () => {
    expect(placeCrop({ x: 100, y: 50, width: 400, height: 400 }, 0.5, 1000, 220)).toEqual({
      x: 50,
      y: 25,
      width: 200,
      height: 195,
    })
  })
})
