// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { renditionKey } from '@tahti/images'
import { config } from '../config.js'
import { presignedThumbUrl, THUMB_WIDTH, thumbKeyApplies } from './image-thumb.js'
import { presignedGetUrl } from './minio.js'
import { publicMediaUrl } from './public-media-url.js'

const COVER_PRESIGN_SEC = 3600

/** Covers uploaded for a public collection while `MINIO_PUBLIC_COLLECTION_COVERS`
 * is on live under this anonymous-read prefix. Everything else stays under
 * `collections/` (not anonymous-read, presigned). */
export const PUBLIC_COLLECTION_COVER_PREFIX = 'public-collection-covers/'

const PRIVATE_COLLECTION_COVER_PREFIX = 'collections/'

type CoverSource = {
  coverUrl: string | null
  coverKey: string | null
  isPublic?: boolean
}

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

/** Key prefix for a new cover upload: public collections get the anonymous-read
 * prefix when the flag is on, private ones never do. */
export function collectionCoverUploadPrefix(
  owner: string,
  slug: string,
  isPublic: boolean,
): string {
  const root =
    isPublic && config.minio.publicCollectionCovers
      ? PUBLIC_COLLECTION_COVER_PREFIX
      : PRIVATE_COLLECTION_COVER_PREFIX
  return `${root}${owner}/${slug}/`
}

/** Both prefixes a cover upload for this collection may use. */
export function collectionCoverUploadPrefixes(owner: string, slug: string): string[] {
  return [
    `${PRIVATE_COLLECTION_COVER_PREFIX}${owner}/${slug}/`,
    `${PUBLIC_COLLECTION_COVER_PREFIX}${owner}/${slug}/`,
  ]
}

/** A key may be served as a plain public URL only when the flag is on, it sits under
 * the anonymous-read prefix, and the collection is public. `isPublic` left undefined
 * (caller did not load it) is treated as not public, so the cover is presigned. */
export function isPubliclyServedCoverKey(key: string, isPublic: boolean | undefined): boolean {
  return (
    config.minio.publicCollectionCovers &&
    isPublic === true &&
    key.startsWith(PUBLIC_COLLECTION_COVER_PREFIX)
  )
}

function publicThumbUrl(key: string): string | null {
  if (!thumbKeyApplies(key)) return null
  return publicMediaUrl(renditionKey(key, THUMB_WIDTH))
}

/** Collection covers aren't gated by isPublic at upload time, so — unlike
 * avatars/press-kit/sound banners — the tahti/collections prefix is NOT
 * publicly readable. Every read path must resolve through here instead of
 * using collection.coverUrl directly. Covers of public collections uploaded
 * under the public prefix come back as stable public URLs instead of a fresh
 * presigned URL per response. */
export async function resolveCollectionCoverUrl(collection: CoverSource): Promise<string | null> {
  const key = collectionCoverKey(collection)
  if (!key) return collection.coverUrl
  if (isPubliclyServedCoverKey(key, collection.isPublic)) return publicMediaUrl(key)
  return presignedGetUrl(key, COVER_PRESIGN_SEC)
}

/** Cover URL plus a 640 px copy for grids and rows. */
export async function resolveCollectionCover(
  collection: CoverSource,
): Promise<{ coverUrl: string | null; coverThumbUrl: string | null }> {
  const key = collectionCoverKey(collection)
  if (!key) return { coverUrl: collection.coverUrl, coverThumbUrl: null }
  if (isPubliclyServedCoverKey(key, collection.isPublic)) {
    return { coverUrl: publicMediaUrl(key), coverThumbUrl: publicThumbUrl(key) }
  }
  const [coverUrl, coverThumbUrl] = await Promise.all([
    presignedGetUrl(key, COVER_PRESIGN_SEC),
    presignedThumbUrl(key, COVER_PRESIGN_SEC),
  ])
  return { coverUrl, coverThumbUrl }
}
