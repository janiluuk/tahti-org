// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { absoluteArtworkUrl } from '@tahti/db'
import { config } from '../config.js'
import { presignedGetUrl } from './minio.js'

/** A private-bucket object (presigned on demand) or a public image URL. */
export type OgImageSource = { key: string } | { url: string }

export type OgImage = { url: string; type: string | null }

export type OgImageKind = 'collection' | 'release'

const OG_IMAGE_PRESIGN_SEC = 3600

const MIME_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
}

// LinkedIn, older Slack and iMessage prefer JPEG/PNG/GIF. Almost every
// unfurler rejects SVG; AVIF/HEIC are still sparse. WebP works for Google,
// Facebook and X — use it only when no preferred raster is available.
const NEVER_OG_EXTENSIONS = new Set(['avif', 'heic', 'heif', 'svg', 'svgz'])
const PREFERRED_UNSAFE_EXTENSIONS = new Set(['webp', ...NEVER_OG_EXTENSIONS])

function extensionOf(pathOrUrl: string): string | null {
  const path = pathOrUrl.split(/[?#]/)[0] ?? ''
  const match = /\.([a-z0-9]+)$/i.exec(path)
  return match?.[1]?.toLowerCase() ?? null
}

/** JPEG/PNG/GIF (or extensionless CDN) — preferred for link previews. */
export function isCrawlerSafeImage(pathOrUrl: string): boolean {
  const ext = extensionOf(pathOrUrl)
  return ext === null || !PREFERRED_UNSAFE_EXTENSIONS.has(ext)
}

/** Preferred formats plus WebP; still rejects SVG/AVIF/HEIC. */
export function isUsableOgImage(pathOrUrl: string): boolean {
  const ext = extensionOf(pathOrUrl)
  return ext === null || !NEVER_OG_EXTENSIONS.has(ext)
}

export function ogImageMimeType(pathOrUrl: string): string | null {
  const ext = extensionOf(pathOrUrl)
  if (!ext) return null
  if (ext === 'webp') return 'image/webp'
  return MIME_BY_EXTENSION[ext] ?? null
}

export function siteOgImageUrl(): string {
  return absoluteArtworkUrl('/og-image.png')
}

function firstMatchingSource(
  candidates: ReadonlyArray<OgImageSource | string | null | undefined>,
  accept: (path: string) => boolean,
): OgImageSource | null {
  for (const candidate of candidates) {
    if (!candidate) continue
    const source = typeof candidate === 'string' ? { url: candidate } : candidate
    const path = 'key' in source ? source.key : source.url
    if (path && accept(path)) return source
  }
  return null
}

/** First preferred raster, else first usable WebP, else null for the site image. */
export function pickOgImageSource(
  candidates: ReadonlyArray<OgImageSource | string | null | undefined>,
): OgImageSource | null {
  return (
    firstMatchingSource(candidates, isCrawlerSafeImage) ??
    firstMatchingSource(candidates, isUsableOgImage)
  )
}

export function stableOgImageUrl(kind: OgImageKind, slug: string): string {
  return `${config.apiUrl.replace(/\/$/, '')}/api/og/image/${kind}/${encodeURIComponent(slug)}`
}

/** What og:image carries. Bucket objects go behind the stable redirect
 * route: a presigned URL expires after an hour while Facebook, Slack and X
 * keep the unfurl cached for weeks. */
export function ogImageForPage(source: OgImageSource | null, stableUrl: string): OgImage {
  if (!source) return { url: siteOgImageUrl(), type: 'image/png' }
  if ('key' in source) return { url: stableUrl, type: ogImageMimeType(source.key) }
  return { url: absoluteArtworkUrl(source.url), type: ogImageMimeType(source.url) }
}

/** og:image from public URLs only (avatars, banners, presets), which need no redirect. */
export function publicOgImage(candidates: ReadonlyArray<string | null | undefined>): OgImage {
  const preferred = candidates.find((c): c is string => !!c && isCrawlerSafeImage(c))
  const url = preferred ?? candidates.find((c): c is string => !!c && isUsableOgImage(c))
  if (!url) return { url: siteOgImageUrl(), type: 'image/png' }
  return { url: absoluteArtworkUrl(url), type: ogImageMimeType(url) }
}

/** Where the stable route redirects to right now. */
export async function ogImageRedirectTarget(source: OgImageSource | null): Promise<string> {
  if (!source) return siteOgImageUrl()
  if ('key' in source) return presignedGetUrl(source.key, OG_IMAGE_PRESIGN_SEC)
  return absoluteArtworkUrl(source.url)
}
