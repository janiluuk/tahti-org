// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import {
  MAX_IMAGE_BYTES,
  inspectImage,
  renderRenditions,
  renditionKey,
  renditionKeys,
} from '@tahti/images'
import { getObjectBuffer, headObjectSize, putObjectBuffer } from './minio.js'
import { deleteUserMediaObject } from './user-media-store.js'

type WarnLog = { warn: (obj: unknown, msg: string) => void }

export type StoredImageResult = { ok: true } | { ok: false; status: 400 | 413 | 415; error: string }

const TOO_LARGE = { ok: false, status: 413, error: 'Image is too large (25 MB max)' } as const

type ImageCheckOk = Extract<Awaited<ReturnType<typeof inspectImage>>, { ok: true }>

async function checkImage(
  bytes: Buffer,
): Promise<ImageCheckOk | Extract<StoredImageResult, { ok: false }>> {
  const check = await inspectImage(bytes)
  if (check.ok) return check
  if (check.reason === 'not-an-image') {
    return { ok: false, status: 415, error: 'The file is not a supported image' }
  }
  return check.reason === 'too-large'
    ? TOO_LARGE
    : { ok: false, status: 413, error: 'Image dimensions are too large' }
}

async function writeRenditions(
  key: string,
  bytes: Buffer,
  check: ImageCheckOk,
  log?: WarnLog,
): Promise<void> {
  if (!check.renderable) return
  // Renditions are an optimisation: clients fall back to the original URL
  // when one is missing, so a render failure must not fail the upload.
  try {
    const renditions = await renderRenditions(bytes, { animated: check.animated })
    for (const { width, body } of renditions) {
      await putObjectBuffer(renditionKey(key, width), body, 'image/webp')
    }
  } catch (err) {
    log?.warn({ err, key }, 'image renditions failed')
  }
}

/** Checks an image the client PUT straight to storage and writes its WebP
 * renditions. A file that fails the check is deleted, since nothing will
 * reference it. */
export async function processStoredImage(key: string, log?: WarnLog): Promise<StoredImageResult> {
  const size = await headObjectSize(key)
  if (size == null) return { ok: false, status: 400, error: 'Upload not found' }
  if (size > MAX_IMAGE_BYTES) {
    await deleteUserMediaObject(key)
    return TOO_LARGE
  }
  const bytes = await getObjectBuffer(key)
  const check = await checkImage(bytes)
  if (!check.ok) {
    await deleteUserMediaObject(key)
    return check
  }
  await writeRenditions(key, bytes, check, log)
  return { ok: true }
}

/** Stores an image the server fetched itself (pasted URL, import) together
 * with its renditions. Nothing is written when the check fails. */
export async function storeFetchedImage(
  key: string,
  bytes: Buffer,
  contentType: string,
  log?: WarnLog,
): Promise<StoredImageResult> {
  const check = await checkImage(bytes)
  if (!check.ok) return check
  await putObjectBuffer(key, bytes, contentType)
  await writeRenditions(key, bytes, check, log)
  return { ok: true }
}

export async function deleteImageRenditions(key: string): Promise<void> {
  await Promise.all(renditionKeys(key).map((rendition) => deleteUserMediaObject(rendition)))
}
