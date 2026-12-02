// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { config } from '../config.js'
import { presignedThumbUrl } from './image-thumb.js'
import { presignedGetUrl } from './minio.js'

const COVER_PRESIGN_SEC = 3600

/** Existing rows from before coverKey existed only have a public-style coverUrl —
 * derive the object key from it when it points at our own bucket, so legacy covers
 * still resolve to a presigned URL instead of silently 403ing once the bucket's
 * anonymous-read grant for tahti/collections is removed. */
function keyFromOwnUrl(url: string): string | null {
  const prefix = `${config.minio.publicEndpoint.replace(/\/$/, '')}/${config.minio.bucket}/`
  if (!url.startsWith(prefix)) return null
  return url.slice(prefix.length) || null
}

/** The bucket object key behind a collection cover, or null for an external URL. */
export function collectionCoverKey(collection: {
  coverUrl: string | null
  coverKey: string | null
}): string | null {
  return collection.coverKey ?? (collection.coverUrl ? keyFromOwnUrl(collection.coverUrl) : null)
}

/** Collection covers aren't gated by isPublic at upload time, so — unlike
 * avatars/press-kit/sound banners — the tahti/collections prefix is NOT
 * publicly readable. Every read path must resolve through here instead of
 * using collection.coverUrl directly. */
export async function resolveCollectionCoverUrl(collection: {
  coverUrl: string | null
  coverKey: string | null
}): Promise<string | null> {
  const key = collectionCoverKey(collection)
  if (key) return presignedGetUrl(key, COVER_PRESIGN_SEC)
  return collection.coverUrl
}

/** Cover URL plus a presigned 640 px copy for grids and rows. */
export async function resolveCollectionCover(collection: {
  coverUrl: string | null
  coverKey: string | null
}): Promise<{ coverUrl: string | null; coverThumbUrl: string | null }> {
  const key = collectionCoverKey(collection)
  if (!key) return { coverUrl: collection.coverUrl, coverThumbUrl: null }
  const [coverUrl, coverThumbUrl] = await Promise.all([
    presignedGetUrl(key, COVER_PRESIGN_SEC),
    presignedThumbUrl(key, COVER_PRESIGN_SEC),
  ])
  return { coverUrl, coverThumbUrl }
}
