// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it, vi } from 'vitest'
import { BACKDROP_COPY_MIN_AGE_MS, processBackdropVideoCleanup } from './backdrop-video-cleanup.js'

const NOW = new Date('2026-12-02T03:00:00Z')
const OLD = new Date(NOW.getTime() - 2 * BACKDROP_COPY_MIN_AGE_MS)
const FRESH = new Date(NOW.getTime() - 10 * 60 * 1000)

function storage(objects: Record<string, Date>) {
  const store = new Map(Object.entries(objects))
  return {
    store,
    async *list(prefix: string) {
      for (const [key, lastModified] of store) {
        if (key.startsWith(prefix)) yield { key, sizeBytes: 1, lastModified }
      }
    },
    deleteObject: vi.fn(async (key: string) => {
      store.delete(key)
    }),
  }
}

describe('processBackdropVideoCleanup', () => {
  it('deletes the copies of videos nothing shows, keeping originals and fresh copies', async () => {
    const s = storage({
      'channel-backdrops/a/now.mp4': OLD,
      'channel-backdrops/a/now.mp4.h720.mp4': OLD,
      'channel-backdrops/a/now.mp4.poster.jpg': OLD,
      'channel-backdrops/a/replaced.mp4': OLD,
      'channel-backdrops/a/replaced.mp4.h720.mp4': OLD,
      'channel-backdrops/a/replaced.mp4.h1080.mp4': OLD,
      'channel-backdrops/a/replaced.mp4.poster.jpg': OLD,
      'channel-backdrops/a/just-uploaded.mp4.h720.mp4': FRESH,
      'collections/a/removed.webm': OLD,
      'collections/a/removed.webm.h720.mp4': OLD,
      'collections/a/cover.jpg': OLD,
    })
    const result = await processBackdropVideoCleanup({
      list: s.list,
      referencedKeys: async () => new Set(['channel-backdrops/a/now.mp4']),
      deleteObject: s.deleteObject,
      now: () => NOW,
    })

    expect(result).toEqual({ deleted: 4 })
    expect([...s.store.keys()].sort()).toEqual([
      'channel-backdrops/a/just-uploaded.mp4.h720.mp4',
      'channel-backdrops/a/now.mp4',
      'channel-backdrops/a/now.mp4.h720.mp4',
      'channel-backdrops/a/now.mp4.poster.jpg',
      'channel-backdrops/a/replaced.mp4',
      'collections/a/cover.jpg',
      'collections/a/removed.webm',
    ])
  })

  it('does not read references when there is nothing to delete', async () => {
    const referencedKeys = vi.fn()
    const s = storage({ 'channel-backdrops/a/x.mp4': OLD })
    expect(
      await processBackdropVideoCleanup({
        list: s.list,
        referencedKeys,
        deleteObject: s.deleteObject,
        now: () => NOW,
      }),
    ).toEqual({ deleted: 0 })
    expect(referencedKeys).not.toHaveBeenCalled()
  })
})
