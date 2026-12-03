// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BACKDROP_ORIGINAL_MIN_AGE_MS,
  backdropOriginalsSweepModeFromEnv,
  processBackdropOriginalsSweep,
  type BackdropOriginalsSweepMode,
} from './backdrop-originals-sweep.js'

const NOW = new Date('2026-12-03T03:00:00Z')
const OLD = new Date(NOW.getTime() - 2 * BACKDROP_ORIGINAL_MIN_AGE_MS)
const RECENT = new Date(NOW.getTime() - 5 * 24 * 60 * 60 * 1000)

function storage() {
  const store = new Map<string, Date>(
    Object.entries({
      'channel-backdrops/a/shown.mp4': OLD,
      'channel-backdrops/a/shown.mp4.h720.mp4': OLD,
      'channel-backdrops/a/replaced.mp4': OLD,
      'channel-backdrops/a/replaced.mp4.h720.mp4': OLD,
      'channel-backdrops/a/replaced.mp4.poster.jpg': OLD,
      'channel-backdrops/a/swapped-last-week.mp4': RECENT,
      'channel-backdrops/a/picture.jpg': OLD,
      'collections/a/other.mp4': OLD,
    }),
  )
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

function run(mode: BackdropOriginalsSweepMode, s: ReturnType<typeof storage>) {
  return processBackdropOriginalsSweep({
    mode,
    list: s.list,
    referencedKeys: async () => new Set(['channel-backdrops/a/shown.mp4']),
    deleteObject: s.deleteObject,
    now: () => NOW,
  })
}

describe('processBackdropOriginalsSweep', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('deletes an unused original older than 30 days with its copies when applying', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const s = storage()
    expect(await run('apply', s)).toEqual({ candidates: 1, deleted: 1 })
    expect([...s.store.keys()].sort()).toEqual([
      'channel-backdrops/a/picture.jpg',
      'channel-backdrops/a/shown.mp4',
      'channel-backdrops/a/shown.mp4.h720.mp4',
      'channel-backdrops/a/swapped-last-week.mp4',
      'collections/a/other.mp4',
    ])
  })

  it('only reports in dry-run and does nothing when off', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const s = storage()
    expect(await run('dry-run', s)).toEqual({ candidates: 1, deleted: 0 })
    expect(log).toHaveBeenCalledWith(expect.stringContaining('channel-backdrops/a/replaced.mp4'))
    expect(await run('off', s)).toEqual({ candidates: 0, deleted: 0 })
    expect(s.deleteObject).not.toHaveBeenCalled()
  })

  it('reads the mode from the environment, defaulting to dry-run', () => {
    expect(backdropOriginalsSweepModeFromEnv(undefined)).toBe('dry-run')
    expect(backdropOriginalsSweepModeFromEnv('apply')).toBe('apply')
    expect(backdropOriginalsSweepModeFromEnv('off')).toBe('off')
    expect(backdropOriginalsSweepModeFromEnv('true')).toBe('dry-run')
  })
})
