// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import {
  MAX_IMAGE_BYTES,
  RENDITION_WIDTHS,
  inspectImage,
  isRenditionKey,
  renderRenditions,
  renditionKey,
} from '@tahti/images'
import { getObjectBytes, listObjects, putObjectBytes, type ListedObject } from '../lib/minio.js'

/** Storage prefixes that hold user and imported images. Audio, HLS and
 * recordings live elsewhere and are never scanned. */
export const IMAGE_PREFIXES = [
  'archive/',
  'avatars/',
  'channel-members/',
  'collections/',
  'media/',
  'posts/',
  'press-kit/',
  'public-collection-covers/',
  'releases/',
  'sound/',
] as const

const IMAGE_EXTENSION = /\.(jpe?g|png|webp|gif|avif)$/i
const PER_RUN = 200

export interface BackfillDeps {
  list: (prefix: string) => AsyncIterable<ListedObject>
  read: (key: string) => Promise<Buffer>
  write: (key: string, body: Buffer, contentType: string) => Promise<void>
}

const storage: BackfillDeps = { list: listObjects, read: getObjectBytes, write: putObjectBytes }

/** Images whose largest rendition is missing. A rendition sits next to its
 * original, so one listing of the prefix answers this without HEAD calls. */
export async function imagesMissingRenditions(
  prefix: string,
  list: BackfillDeps['list'],
): Promise<ListedObject[]> {
  const keys = new Set<string>()
  const originals: ListedObject[] = []
  for await (const object of list(prefix)) {
    keys.add(object.key)
    if (IMAGE_EXTENSION.test(object.key) && !isRenditionKey(object.key)) originals.push(object)
  }
  const largest = RENDITION_WIDTHS[RENDITION_WIDTHS.length - 1]!
  return originals.filter((object) => !keys.has(renditionKey(object.key, largest)))
}

/** Nightly: writes renditions for images stored before uploads made them,
 * or by code paths that skip the upload check. */
export async function processImageRenditionsBackfillJob(deps: BackfillDeps = storage): Promise<{
  rendered: number
  skipped: number
  remaining: number
}> {
  let rendered = 0
  let skipped = 0
  let remaining = 0
  for (const prefix of IMAGE_PREFIXES) {
    for (const object of await imagesMissingRenditions(prefix, deps.list)) {
      if (rendered + skipped >= PER_RUN) {
        remaining += 1
        continue
      }
      if (object.sizeBytes > MAX_IMAGE_BYTES) {
        skipped += 1
        continue
      }
      const bytes = await deps.read(object.key)
      const check = await inspectImage(bytes)
      if (!check.ok || !check.renderable) {
        skipped += 1
        continue
      }
      try {
        for (const { width, body } of await renderRenditions(bytes, { animated: check.animated })) {
          await deps.write(renditionKey(object.key, width), body, 'image/webp')
        }
        rendered += 1
      } catch (err) {
        console.warn('[worker] image-renditions-backfill failed', object.key, err)
        skipped += 1
      }
    }
  }
  return { rendered, skipped, remaining }
}
