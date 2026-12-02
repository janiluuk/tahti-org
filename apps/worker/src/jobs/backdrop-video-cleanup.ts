// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { BACKGROUND_VIDEO_PREFIXES, backdropVideoOriginalOf } from '@tahti/shared'
import { deleteObject, listObjects, type ListedObject } from '../lib/minio.js'
import { referencedBackgroundVideoKeys } from '../lib/background-video-refs.js'

/** Copies written in the last day may belong to an upload whose URL the
 * client has not saved yet. */
export const BACKDROP_COPY_MIN_AGE_MS = 24 * 60 * 60 * 1000

export interface BackdropCleanupDeps {
  list: (prefix: string) => AsyncIterable<ListedObject>
  referencedKeys: () => Promise<Set<string>>
  deleteObject: (key: string) => Promise<void>
  now: () => Date
}

const defaultDeps: BackdropCleanupDeps = {
  list: listObjects,
  referencedKeys: () => referencedBackgroundVideoKeys(),
  deleteObject,
  now: () => new Date(),
}

/** Nightly: deletes the 720p/1080p copies and poster of background videos
 * that no channel, collection, sound or profile shows any more (replaced or
 * removed). The uploaded original is kept. */
export async function processBackdropVideoCleanup(
  deps: BackdropCleanupDeps = defaultDeps,
): Promise<{ deleted: number }> {
  const cutoff = deps.now().getTime() - BACKDROP_COPY_MIN_AGE_MS
  const candidates: Array<{ key: string; original: string }> = []
  for (const prefix of BACKGROUND_VIDEO_PREFIXES) {
    for await (const object of deps.list(`${prefix}/`)) {
      const original = backdropVideoOriginalOf(object.key)
      if (original && object.lastModified.getTime() < cutoff) {
        candidates.push({ key: object.key, original })
      }
    }
  }
  if (candidates.length === 0) return { deleted: 0 }

  // Read after listing, so a backdrop saved meanwhile keeps its copies.
  const referenced = await deps.referencedKeys()
  let deleted = 0
  for (const { key, original } of candidates) {
    if (referenced.has(original)) continue
    await deps.deleteObject(key)
    deleted += 1
  }
  return { deleted }
}
