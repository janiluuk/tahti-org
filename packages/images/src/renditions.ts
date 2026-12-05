// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import sharp from 'sharp'

/** Widths every stored raster image is re-encoded to. Clients build the
 * rendition URL from the original URL with {@link renditionKey}, so this list
 * is part of the public contract with tahti-web. */
export const RENDITION_WIDTHS = [256, 384, 640, 1280] as const
export type RenditionWidth = (typeof RENDITION_WIDTHS)[number]

export const MAX_IMAGE_BYTES = 25 * 1024 * 1024
/** Width × height of one frame. Guards against decompression bombs: a tiny
 * PNG can declare a canvas that needs gigabytes to decode. */
export const MAX_IMAGE_PIXELS = 50_000_000
const MAX_FRAMES = 600

const RENDERABLE_FORMATS = new Set(['jpeg', 'png', 'webp', 'gif', 'avif', 'tiff'])

const RENDITION_SUFFIX = /\.w\d+\.webp$/

export function renditionKey(key: string, width: RenditionWidth): string {
  return `${key}.w${width}.webp`
}

export function renditionKeys(key: string): string[] {
  return RENDITION_WIDTHS.map((width) => renditionKey(key, width))
}

export function isRenditionKey(key: string): boolean {
  return RENDITION_SUFFIX.test(key)
}

export type ImageCheckFailure = 'too-large' | 'too-many-pixels' | 'not-an-image'

export type ImageCheck =
  | {
      ok: true
      format: string
      width: number
      height: number
      animated: boolean
      /** False for formats kept as uploaded (SVG, HEIC): no renditions. */
      renderable: boolean
    }
  | { ok: false; reason: ImageCheckFailure }

/** Reads only the header, so it is cheap even for large files. */
export async function inspectImage(bytes: Buffer): Promise<ImageCheck> {
  if (bytes.length > MAX_IMAGE_BYTES) return { ok: false, reason: 'too-large' }
  let meta: sharp.Metadata
  try {
    meta = await sharp(bytes, { limitInputPixels: false }).metadata()
  } catch {
    return { ok: false, reason: 'not-an-image' }
  }
  const { format, width, height } = meta
  if (!format || !width || !height) return { ok: false, reason: 'not-an-image' }
  const frames = meta.pages ?? 1
  const frameHeight = meta.pageHeight ?? height
  if (width * frameHeight > MAX_IMAGE_PIXELS || frames > MAX_FRAMES) {
    return { ok: false, reason: 'too-many-pixels' }
  }
  return {
    ok: true,
    format,
    width,
    height: frameHeight,
    animated: frames > 1,
    renderable: RENDERABLE_FORMATS.has(format),
  }
}

export interface Rendition {
  width: RenditionWidth
  body: Buffer
}

/** WebP copies at every {@link RENDITION_WIDTHS} width. Smaller sources are
 * never upscaled, so every width always exists and clients need no list of
 * which ones were made. `widths` limits the set, e.g. to the ones a backfill
 * found missing. Animation is kept. */
export async function renderRenditions(
  bytes: Buffer,
  options: { animated: boolean; widths?: readonly RenditionWidth[] },
): Promise<Rendition[]> {
  const renditions: Rendition[] = []
  for (const width of options.widths ?? RENDITION_WIDTHS) {
    let pipeline = sharp(bytes, {
      animated: options.animated,
      limitInputPixels: MAX_IMAGE_PIXELS,
    })
    // EXIF orientation only exists on still photos; rotate() on a multi-frame
    // pipeline would rotate the stacked frame sheet as one image.
    if (!options.animated) pipeline = pipeline.rotate()
    const body = await pipeline
      .resize({ width, withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer()
    renditions.push({ width, body })
  }
  return renditions
}
