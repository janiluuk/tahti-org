// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import {
  backdropVideoPosterKey,
  backdropVideoRenditionKey,
  BACKDROP_VIDEO_HEIGHTS,
  isBackgroundVideoOriginalKey,
} from '@tahti/shared'
import { deleteObject, listObjects, type ListedObject } from '../lib/minio.js'
import { referencedBackgroundVideoKeys } from '../lib/background-video-refs.js'

/** Channel backdrop uploads are the one folder whose videos exist only to be
 * a background; other prefixes can hold the same file for other uses. */
export const BACKDROP_ORIGINALS_PREFIX = 'channel-backdrops/'

/** An artist who swapped a backdrop can still switch back to the old upload
 * for this long, so the original is kept well past the copies. */
export const BACKDROP_ORIGINAL_MIN_AGE_MS = 30 * 24 * 60 * 60 * 1000

export type BackdropOriginalsSweepMode = 'off' | 'dry-run' | 'apply'

export function backdropOriginalsSweepModeFromEnv(
  value: string | undefined,
): BackdropOriginalsSweepMode {
  return value === 'apply' || value === 'off' ? value : 'dry-run'
}

export interface BackdropOriginalsSweepDeps {
  mode: BackdropOriginalsSweepMode
  list: (prefix: string) => AsyncIterable<ListedObject>
  referencedKeys: () => Promise<Set<string>>
  deleteObject: (key: string) => Promise<void>
  now: () => Date
}

const defaultDeps: BackdropOriginalsSweepDeps = {
  mode: backdropOriginalsSweepModeFromEnv(process.env.BACKDROP_ORIGINALS_SWEEP),
  list: listObjects,
  referencedKeys: () => referencedBackgroundVideoKeys(),
  deleteObject,
  now: () => new Date(),
}

/**
 * Daily: finds uploaded backdrop videos under `channel-backdrops/` that no
 * channel, collection, sound, profile or live-show row shows any more and
 * that are older than 30 days, and deletes them with their copies and
 * poster. `BACKDROP_ORIGINALS_SWEEP` is `dry-run` (default: only logs what
 * it would delete), `apply` or `off`. Companion to `backdrop-video-cleanup`,
 * which removes the copies a day after a backdrop stops being shown and
 * keeps the original.
 */
export async function processBackdropOriginalsSweep(
  deps: BackdropOriginalsSweepDeps = defaultDeps,
): Promise<{ candidates: number; deleted: number }> {
  if (deps.mode === 'off') return { candidates: 0, deleted: 0 }
  const cutoff = deps.now().getTime() - BACKDROP_ORIGINAL_MIN_AGE_MS
  const stored = new Set<string>()
  const old: string[] = []
  for await (const object of deps.list(BACKDROP_ORIGINALS_PREFIX)) {
    stored.add(object.key)
    if (isBackgroundVideoOriginalKey(object.key) && object.lastModified.getTime() < cutoff) {
      old.push(object.key)
    }
  }
  if (old.length === 0) return { candidates: 0, deleted: 0 }

  // Read after listing, so a backdrop saved meanwhile keeps its original.
  const referenced = await deps.referencedKeys()
  const unused = old.filter((key) => !referenced.has(key))
  if (unused.length === 0) return { candidates: 0, deleted: 0 }

  let deleted = 0
  if (deps.mode === 'apply') {
    for (const key of unused) {
      const copies = [
        ...BACKDROP_VIDEO_HEIGHTS.map((height) => backdropVideoRenditionKey(key, height)),
        backdropVideoPosterKey(key),
      ].filter((copy) => stored.has(copy))
      for (const target of [...copies, key]) await deps.deleteObject(target)
      deleted += 1
    }
  }
  console.log(
    JSON.stringify({
      component: 'backdrop-originals-sweep',
      msg: `${unused.length} unused backdrop original(s) older than 30 days`,
      mode: deps.mode,
      deleted,
      keys: unused.slice(0, 20),
    }),
  )
  return { candidates: unused.length, deleted }
}
