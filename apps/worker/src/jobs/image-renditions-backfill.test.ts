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
  it('lists only images without their largest rendition', async () => {
    const store = memoryStorage({
      'media/a/done.jpg': Buffer.from('x'),
      'media/a/done.jpg.w1280.webp': Buffer.from('x'),
      'media/a/new.png': Buffer.from('x'),
      'media/a/notes.pdf': Buffer.from('x'),
    })
    const missing = await imagesMissingRenditions('media/', store.list)
    expect(missing.map((object) => object.key)).toEqual(['media/a/new.png'])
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
      'avatars/a/avatar-1.png.w640.webp',
    ])
    expect(await processImageRenditionsBackfillJob(store)).toEqual({
      rendered: 0,
      skipped: 1,
      remaining: 0,
    })
  })
})
