// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { isRenditionKey, renditionKey, type RenditionWidth } from '@tahti/images'
import { presignedGetUrl } from './minio.js'

export const THUMB_WIDTH: RenditionWidth = 640

const RENDERED_KEY = /\.(jpe?g|png|webp|gif|avif|tiff?)$/i

/** True when a stored image has a 640 px copy (not SVG/HEIC, not itself a copy). */
export function thumbKeyApplies(key: string): boolean {
  return RENDERED_KEY.test(key) && !isRenditionKey(key)
}

/** Presigned link to the 640 px WebP copy of a private image. A presigned
 * original's signature covers only its own key, so clients cannot derive the
 * copy the way they do for public URLs. Null for formats stored without
 * copies (SVG, HEIC). The copy can be missing until the backfill reaches it;
 * clients then fall back to the original URL. */
export async function presignedThumbUrl(key: string, expiresInSec: number): Promise<string | null> {
  if (!thumbKeyApplies(key)) return null
  return presignedGetUrl(renditionKey(key, THUMB_WIDTH), expiresInSec)
}
