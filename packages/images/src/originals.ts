// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import sharp from 'sharp'
import { MAX_IMAGE_PIXELS } from './renditions.js'

/** Longest edge of a kept original. Enough to re-crop any image slot. */
export const ORIGINAL_MAX_EDGE = 4096

const OUTPUT: Record<string, { contentType: string; encode: (s: sharp.Sharp) => sharp.Sharp }> = {
  jpeg: { contentType: 'image/jpeg', encode: (s) => s.jpeg({ quality: 90 }) },
  png: { contentType: 'image/png', encode: (s) => s.png() },
  webp: { contentType: 'image/webp', encode: (s) => s.webp({ quality: 90 }) },
}

export interface NormalizedOriginal {
  body: Buffer
  contentType: string
  width: number
  height: number
  /** Output width over the upright source width; multiply a crop picked on
   * the upload by this to place it on the stored original. */
  scale: number
}

/** Turns a picked image upright, caps its longest edge at
 * {@link ORIGINAL_MAX_EDGE} and drops EXIF / GPS metadata. Null for formats
 * the crop step does not handle (GIF, SVG, HEIC). */
export async function normalizeOriginal(bytes: Buffer): Promise<NormalizedOriginal | null> {
  const meta = await sharp(bytes, { limitInputPixels: MAX_IMAGE_PIXELS }).metadata()
  const output = meta.format ? OUTPUT[meta.format] : undefined
  if (!output || !meta.width || !meta.height || (meta.pages ?? 1) > 1) return null
  // Orientations 5-8 rotate by 90 degrees, so the upright width is the
  // stored height. Browsers draw the image upright, so crops arrive upright.
  const uprightWidth = (meta.orientation ?? 1) >= 5 ? meta.height : meta.width
  const pipeline = sharp(bytes, { limitInputPixels: MAX_IMAGE_PIXELS }).rotate().resize({
    width: ORIGINAL_MAX_EDGE,
    height: ORIGINAL_MAX_EDGE,
    fit: 'inside',
    withoutEnlargement: true,
  })
  const { data, info } = await output.encode(pipeline).toBuffer({ resolveWithObject: true })
  return {
    body: data,
    contentType: output.contentType,
    width: info.width,
    height: info.height,
    scale: info.width / uprightWidth,
  }
}
