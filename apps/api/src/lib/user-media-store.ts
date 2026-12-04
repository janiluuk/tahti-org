// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { DeleteObjectCommand, HeadObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3'
import { isRenditionKey } from '@tahti/images'
import { config } from '../config.js'
import { s3 } from './minio.js'

export interface StoredMediaObject {
  key: string
  sizeBytes: number
  lastModified: Date
  /** S3/MinIO ETag (MD5 for single-part puts). Same bytes ⇒ same etag. */
  etag: string | null
}

/** Most objects returned for one listing — generic "my media" uploads are ad
 * hoc images, so a single page is plenty. */
const MAX_LISTED_OBJECTS = 500

function normalizeEtag(etag: string | undefined): string | null {
  if (!etag) return null
  return etag.replaceAll('"', '').trim().toLowerCase() || null
}

/** Objects under a user's `media/<username>/` prefix (the key is the only
 * record of these uploads; there is no DB row). */
export async function listUserMediaObjects(prefix: string): Promise<StoredMediaObject[]> {
  const res = await s3.send(
    new ListObjectsV2Command({
      Bucket: config.minio.bucket,
      Prefix: prefix,
      MaxKeys: MAX_LISTED_OBJECTS,
    }),
  )
  return (res.Contents ?? [])
    .filter(
      (item): item is typeof item & { Key: string } =>
        item.Key != null && !isRenditionKey(item.Key),
    )
    .map((item) => ({
      key: item.Key,
      sizeBytes: item.Size ?? 0,
      lastModified: item.LastModified ?? new Date(0),
      etag: normalizeEtag(item.ETag),
    }))
}

export async function headUserMediaObject(
  key: string,
): Promise<{ sizeBytes: number; etag: string | null } | null> {
  try {
    const res = await s3.send(
      new HeadObjectCommand({ Bucket: config.minio.bucket, Key: key }),
    )
    return {
      sizeBytes: res.ContentLength ?? 0,
      etag: normalizeEtag(res.ETag),
    }
  } catch {
    return null
  }
}

export async function userMediaObjectExists(key: string): Promise<boolean> {
  return (await headUserMediaObject(key)) != null
}

export async function deleteUserMediaObject(key: string): Promise<void> {
  await s3.send(new DeleteObjectCommand({ Bucket: config.minio.bucket, Key: key }))
}

/**
 * Among objects that share the same content (etag), pick one survivor:
 * prefer a key still referenced by the account, else the newest.
 */
export function pickCanonicalMediaObject(
  group: StoredMediaObject[],
  used: ReadonlySet<string>,
): StoredMediaObject {
  const referenced = group.filter((object) => used.has(object.key))
  const pool = referenced.length > 0 ? referenced : group
  return [...pool].sort((a, b) => b.lastModified.getTime() - a.lastModified.getTime())[0]!
}

/** Collapse identical files to one entry each; return survivors + keys to delete. */
export function planMediaContentDedupe(
  objects: StoredMediaObject[],
  used: ReadonlySet<string>,
): { keep: StoredMediaObject[]; remove: StoredMediaObject[] } {
  const byEtag = new Map<string, StoredMediaObject[]>()
  const unique: StoredMediaObject[] = []
  for (const object of objects) {
    if (!object.etag) {
      unique.push(object)
      continue
    }
    const list = byEtag.get(object.etag) ?? []
    list.push(object)
    byEtag.set(object.etag, list)
  }
  const keep: StoredMediaObject[] = [...unique]
  const remove: StoredMediaObject[] = []
  for (const group of byEtag.values()) {
    if (group.length === 1) {
      keep.push(group[0]!)
      continue
    }
    const survivor = pickCanonicalMediaObject(group, used)
    keep.push(survivor)
    for (const object of group) {
      if (object.key !== survivor.key) remove.push(object)
    }
  }
  return { keep, remove }
}
