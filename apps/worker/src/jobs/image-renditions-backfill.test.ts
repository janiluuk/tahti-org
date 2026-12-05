// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import {
  imagesMissingRenditions,
  processImageRenditionsBackfillJob,
  type BackfillDeps,
} from './image-renditions-backfill.js'

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

function memoryStorage(initial: Record<string, Buffer>): BackfillDeps & {
  objects: Map<string, Buffer>
} {
  const objects = new Map(Object.entries(initial))
  return {
    objects,
    async *list(prefix) {
      for (const [key, body] of [...objects].sort(([a], [b]) => a.localeCompare(b))) {
        if (key.startsWith(prefix)) yield { key, sizeBytes: body.length, lastModified: new Date(0) }
      }
    },
    read: async (key) => objects.get(key)!,
    write: async (key, body) => {
      objects.set(key, body)
    },
  }
}

describe('imagesMissingRenditions', () => {
  it('lists images missing any rendition, with the widths to make', async () => {
    const store = memoryStorage({
      'media/a/done.jpg': Buffer.from('x'),
      'media/a/done.jpg.w256.webp': Buffer.from('x'),
      'media/a/done.jpg.w384.webp': Buffer.from('x'),
      'media/a/done.jpg.w640.webp': Buffer.from('x'),
      'media/a/done.jpg.w1280.webp': Buffer.from('x'),
      'media/a/old.jpg': Buffer.from('x'),
      'media/a/old.jpg.w256.webp': Buffer.from('x'),
      'media/a/old.jpg.w640.webp': Buffer.from('x'),
      'media/a/old.jpg.w1280.webp': Buffer.from('x'),
      'media/a/new.png': Buffer.from('x'),
      'media/a/notes.pdf': Buffer.from('x'),
    })
    const missing = await imagesMissingRenditions('media/', store.list)
    expect(missing.map(({ object, widths }) => [object.key, widths])).toEqual([
      ['media/a/new.png', [256, 384, 640, 1280]],
      ['media/a/old.jpg', [384]],
    ])
  })
})

describe('processImageRenditionsBackfillJob', () => {
  it('renders missing renditions and skips files that are not images', async () => {
    const store = memoryStorage({
      'avatars/a/avatar-1.png': ONE_PIXEL_PNG,
      'posts/a/p/image-1.jpg': Buffer.from('not really a jpeg'),
    })
    const summary = await processImageRenditionsBackfillJob(store)
    expect(summary).toEqual({ rendered: 1, skipped: 1, remaining: 0 })
    expect([...store.objects.keys()].filter((key) => key.endsWith('.webp')).sort()).toEqual([
      'avatars/a/avatar-1.png.w1280.webp',
      'avatars/a/avatar-1.png.w256.webp',
      'avatars/a/avatar-1.png.w384.webp',
      'avatars/a/avatar-1.png.w640.webp',
    ])
    expect(await processImageRenditionsBackfillJob(store)).toEqual({
      rendered: 0,
      skipped: 1,
      remaining: 0,
    })
  })

  it('fills in only the width an image is missing', async () => {
    const store = memoryStorage({
      'avatars/a/avatar-1.png': ONE_PIXEL_PNG,
      'avatars/a/avatar-1.png.w256.webp': Buffer.from('keep-256'),
      'avatars/a/avatar-1.png.w640.webp': Buffer.from('keep-640'),
      'avatars/a/avatar-1.png.w1280.webp': Buffer.from('keep-1280'),
    })
    expect(await processImageRenditionsBackfillJob(store)).toEqual({
      rendered: 1,
      skipped: 0,
      remaining: 0,
    })
    expect(store.objects.get('avatars/a/avatar-1.png.w256.webp')!.toString()).toBe('keep-256')
    expect(store.objects.get('avatars/a/avatar-1.png.w384.webp')!.length).toBeGreaterThan(8)
  })
})
