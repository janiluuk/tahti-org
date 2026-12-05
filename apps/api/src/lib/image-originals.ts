// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { MAX_IMAGE_BYTES, normalizeOriginal } from '@tahti/images'
import type { ImageCropRect } from '@tahti/shared'
import { config } from '../config.js'
import { getObjectBuffer, headObjectSize, putObjectBuffer } from './minio.js'
import { deleteUserMediaObject } from './user-media-store.js'

/** Image prefixes whose second path segment is the owner's username. */
const OWNED_IMAGE_PREFIXES = [
  'avatars',
  'channel-backdrops',
  'channel-members',
  'collections',
  'media',
  'posts',
  'public-collection-covers',
  'releases',
  'sound',
]

export function originalsPrefix(username: string): string {
  return `originals/${username}/`
}

/** Whether `key` is an image stored under one of `username`'s own prefixes. */
export function ownsImageKey(username: string, key: string): boolean {
  const [prefix, owner, ...rest] = key.split('/')
  return (
    OWNED_IMAGE_PREFIXES.includes(prefix ?? '') &&
    owner === username &&
    rest.length > 0 &&
    !key.includes('..')
  )
}

/** The bucket key behind a stored image's URL: public (`/<bucket>/<key>`),
 * CDN (`/<key>`) or presigned. */
export function imageKeyFromUrl(url: string): string | null {
  let pathname: string
  try {
    pathname = decodeURIComponent(new URL(url).pathname)
  } catch {
    return null
  }
  const path = pathname.replace(/^\/+/, '')
  const bucketPrefix = `${config.minio.bucket}/`
  const key = path.startsWith(bucketPrefix) ? path.slice(bucketPrefix.length) : path
  return key || null
}

/** Fits a crop inside an image of `width` x `height`, after scaling it by
 * `scale`. */
export function placeCrop(
  crop: ImageCropRect,
  scale: number,
  width: number,
  height: number,
): ImageCropRect {
  const x = Math.min(Math.max(0, Math.round(crop.x * scale)), width - 1)
  const y = Math.min(Math.max(0, Math.round(crop.y * scale)), height - 1)
  return {
    x,
    y,
    width: Math.max(1, Math.min(Math.round(crop.width * scale), width - x)),
    height: Math.max(1, Math.min(Math.round(crop.height * scale), height - y)),
  }
}

export type StoredOriginal =
  { ok: true; crop: ImageCropRect } | { ok: false; status: 400 | 413 | 415; error: string }

/** Turns a freshly uploaded original upright, caps it and strips its
 * metadata in place, and moves `crop` onto the stored pixels. A file that
 * fails is deleted. */
export async function storeUploadedOriginal(
  key: string,
  crop: ImageCropRect,
): Promise<StoredOriginal> {
  const size = await headObjectSize(key)
  if (size == null) return { ok: false, status: 400, error: 'Upload not found' }
  if (size > MAX_IMAGE_BYTES) {
    await deleteUserMediaObject(key)
    return { ok: false, status: 413, error: 'Image is too large (25 MB max)' }
  }
  let normalized: Awaited<ReturnType<typeof normalizeOriginal>>
  try {
    normalized = await normalizeOriginal(await getObjectBuffer(key))
  } catch {
    normalized = null
  }
  if (!normalized) {
    await deleteUserMediaObject(key)
    return { ok: false, status: 415, error: 'The file is not a supported image' }
  }
  await putObjectBuffer(key, normalized.body, normalized.contentType)
  return {
    ok: true,
    crop: placeCrop(crop, normalized.scale, normalized.width, normalized.height),
  }
}
