// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

/**
 * Channel backdrop video renditions. The worker writes these next to the
 * uploaded original, and the web client derives their URLs from the
 * original's URL, so the key shapes are a fixed contract.
 */
export const BACKDROP_VIDEO_HEIGHTS = [720, 1080] as const

export type BackdropVideoHeight = (typeof BACKDROP_VIDEO_HEIGHTS)[number]

const VIDEO_KEY = /\.(?:mp4|webm|mov|m4v)$/i
const RENDITION_KEY = /\.(?:mp4|webm|mov|m4v)\.(?:h\d+\.mp4|poster\.jpg)$/i

export function backdropVideoRenditionKey(key: string, height: BackdropVideoHeight): string {
  return `${key}.h${height}.mp4`
}

export function backdropVideoPosterKey(key: string): string {
  return `${key}.poster.jpg`
}

export function isBackdropVideoRenditionKey(key: string): boolean {
  return RENDITION_KEY.test(key)
}

/** True for any key with a video extension, renditions included. */
export function isVideoKey(key: string): boolean {
  return VIDEO_KEY.test(key)
}

/** Top-level storage prefixes, each `<prefix>/<owner>/...`, whose videos can
 * be a channel, collection, sound or profile background. */
export const BACKGROUND_VIDEO_PREFIXES = [
  'channel-backdrops',
  'channel-members',
  'collections',
  'media',
  'posts',
  'releases',
  'sound',
] as const

/** True for an uploaded video under one of `BACKGROUND_VIDEO_PREFIXES`, never
 * for its renditions. */
export function isBackgroundVideoOriginalKey(key: string): boolean {
  const [prefix, owner, ...rest] = key.split('/')
  return (
    (BACKGROUND_VIDEO_PREFIXES as readonly string[]).includes(prefix ?? '') &&
    Boolean(owner) &&
    rest.length > 0 &&
    !key.includes('..') &&
    isVideoKey(key) &&
    !isBackdropVideoRenditionKey(key)
  )
}

/** The owner segment of a background video key (a username, or a user id
 * under `releases/`). */
export function backgroundVideoKeyOwner(key: string): string | undefined {
  return key.split('/')[1]
}

/**
 * The storage key behind a stored background video URL, public
 * (`/<bucket>/<key>`) or CDN (`/<key>`). Null for anything else, including
 * presigned URLs, which clients play as-is. The host is not checked: a key
 * with no stored file is skipped by the worker.
 */
export function backgroundVideoKeyFromUrl(
  url: string | null | undefined,
  bucket: string,
): string | null {
  if (!url) return null
  let path: string
  try {
    const parsed = new URL(url)
    if (parsed.search) return null
    path = decodeURIComponent(parsed.pathname).replace(/^\/+/, '')
  } catch {
    return null
  }
  const key = path.startsWith(`${bucket}/`) ? path.slice(bucket.length + 1) : path
  return isBackgroundVideoOriginalKey(key) ? key : null
}

/** The original a rendition or poster key was made from. */
export function backdropVideoOriginalOf(renditionKey: string): string | null {
  if (!isBackdropVideoRenditionKey(renditionKey)) return null
  return renditionKey.replace(/\.(?:h\d+\.mp4|poster\.jpg)$/i, '')
}
