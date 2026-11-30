// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { backdropVideoRenditionKey } from '@tahti/shared'
import { listAllObjects, type ListedObject } from '../lib/minio.js'
import {
  BACKDROP_KEY_PREFIX,
  isBackdropVideoOriginalKey,
  transcodeBackdropVideo,
  type BackdropTranscodeResult,
} from './transcode-backdrop-video.js'

export const BACKDROP_BACKFILL_LIMIT = 5
/** Fresh uploads already have a queued transcode job; leave them to it. */
export const BACKDROP_BACKFILL_MIN_AGE_MS = 60 * 60 * 1000

export function selectBackdropVideosMissingRenditions(
  objects: readonly Pick<ListedObject, 'key' | 'lastModified'>[],
  now: Date,
  minAgeMs: number = BACKDROP_BACKFILL_MIN_AGE_MS,
): string[] {
  const keys = new Set(objects.map((o) => o.key))
  return objects
    .filter(
      (o) =>
        isBackdropVideoOriginalKey(o.key) &&
        !keys.has(backdropVideoRenditionKey(o.key, 720)) &&
        now.getTime() - o.lastModified.getTime() >= minAgeMs,
    )
    .map((o) => o.key)
    .sort()
}

function shuffle<T>(items: T[]): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j]!, out[i]!]
  }
  return out
}

export interface BackdropBackfillDeps {
  listObjects: (prefix: string) => Promise<Pick<ListedObject, 'key' | 'lastModified'>[]>
  transcode: (key: string) => Promise<BackdropTranscodeResult>
  now: () => Date
  /** Ordering for this run's picks. Random by default so sources that are
   * skipped as invalid (and so never get renditions) cannot hold every slot. */
  order: (keys: string[]) => string[]
}

const defaultDeps: BackdropBackfillDeps = {
  listObjects: listAllObjects,
  transcode: (key) => transcodeBackdropVideo(key),
  now: () => new Date(),
  order: shuffle,
}

export interface BackdropBackfillResult {
  missing: number
  results: Array<{ key: string; status: 'done' | 'skipped' | 'failed'; reason?: string }>
}

export async function processBackdropVideoBackfill(
  deps: BackdropBackfillDeps = defaultDeps,
  limit: number = BACKDROP_BACKFILL_LIMIT,
): Promise<BackdropBackfillResult> {
  const objects = await deps.listObjects(BACKDROP_KEY_PREFIX)
  const missing = selectBackdropVideosMissingRenditions(objects, deps.now())
  const results: BackdropBackfillResult['results'] = []
  for (const key of deps.order(missing).slice(0, limit)) {
    try {
      const result = await deps.transcode(key)
      results.push(
        result.status === 'done'
          ? { key, status: 'done' }
          : { key, status: 'skipped', reason: result.reason },
      )
    } catch (err) {
      results.push({
        key,
        status: 'failed',
        reason: err instanceof Error ? err.message : String(err),
      })
    }
  }
  return { missing: missing.length, results }
}
