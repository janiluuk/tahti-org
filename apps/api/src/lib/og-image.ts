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

// LinkedIn, older Slack and iMessage skip WebP/AVIF/HEIC, and almost every
// unfurler rejects SVG. A path with no extension (external CDN covers) is
// let through, since it is usually a JPEG.
const CRAWLER_UNSAFE_EXTENSIONS = new Set(['webp', 'avif', 'heic', 'heif', 'svg', 'svgz'])

function extensionOf(pathOrUrl: string): string | null {
  const path = pathOrUrl.split(/[?#]/)[0] ?? ''
  const match = /\.([a-z0-9]+)$/i.exec(path)
  return match?.[1]?.toLowerCase() ?? null
}

export function isCrawlerSafeImage(pathOrUrl: string): boolean {
  const ext = extensionOf(pathOrUrl)
  return ext === null || !CRAWLER_UNSAFE_EXTENSIONS.has(ext)
}

export function ogImageMimeType(pathOrUrl: string): string | null {
  const ext = extensionOf(pathOrUrl)
  return ext ? (MIME_BY_EXTENSION[ext] ?? null) : null
}

export function siteOgImageUrl(): string {
  return absoluteArtworkUrl('/og-image.png')
}

/** First candidate a link-preview crawler can render, or null for the site image. */
export function pickOgImageSource(
  candidates: ReadonlyArray<OgImageSource | string | null | undefined>,
): OgImageSource | null {
  for (const candidate of candidates) {
    if (!candidate) continue
    const source = typeof candidate === 'string' ? { url: candidate } : candidate
    const path = 'key' in source ? source.key : source.url
    if (path && isCrawlerSafeImage(path)) return source
  }
  return null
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
  const url = candidates.find((c): c is string => !!c && isCrawlerSafeImage(c))
  if (!url) return { url: siteOgImageUrl(), type: 'image/png' }
  return { url: absoluteArtworkUrl(url), type: ogImageMimeType(url) }
}

/** Where the stable route redirects to right now. */
export async function ogImageRedirectTarget(source: OgImageSource | null): Promise<string> {
  if (!source) return siteOgImageUrl()
  if ('key' in source) return presignedGetUrl(source.key, OG_IMAGE_PRESIGN_SEC)
  return absoluteArtworkUrl(source.url)
}
