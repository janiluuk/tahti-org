// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { createHash } from 'node:crypto'

/**
 * nginx `secure_link` compatible HMAC-ish token for PRIVATE live HLS.
 *
 * Matches the usual secure_link_md5 recipe:
 *   base64url(md5("$expires$uri $secret"))
 * with query args `md5` and `expires` (unix seconds).
 *
 * Segment playlists must be rewritten by the edge (or share the same expiry
 * window and a path prefix check) — this helper only signs the playlist URL
 * the API hands out. See docs/technical/private-hls-signed-get-spike.md.
 */

export const PRIVATE_HLS_DEFAULT_TTL_SEC = 15 * 60

export function privateHlsPathFromUrl(playlistUrl: string): string {
  const url = new URL(playlistUrl)
  return url.pathname
}

export function signPrivateHlsPath(path: string, secret: string, expiresAtSec: number): string {
  const uri = path.startsWith('/') ? path : `/${path}`
  const digest = createHash('md5').update(`${expiresAtSec}${uri} ${secret}`).digest('base64')
  return digest.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

export function verifyPrivateHlsPath(
  path: string,
  secret: string,
  md5: string,
  expiresAtSec: number,
  nowSec: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!Number.isFinite(expiresAtSec) || expiresAtSec < nowSec) {
    return false
  }
  const expected = signPrivateHlsPath(path, secret, expiresAtSec)
  return expected === md5
}

const PLAYLIST_BASENAMES = ['master.m3u8', 'master-free.m3u8', 'index.m3u8'] as const

/**
 * Accept a signature for the request path itself, or for a playlist in the
 * same directory. Lets the edge stamp `?md5=&expires=` onto segment lines of
 * a rewritten playlist without minting a unique digest per `.ts` / `.m4s`.
 */
export function verifyPrivateHlsMount(
  requestPath: string,
  secret: string,
  md5: string,
  expiresAtSec: number,
  nowSec: number = Math.floor(Date.now() / 1000),
): boolean {
  const uri = requestPath.startsWith('/') ? requestPath : `/${requestPath}`
  if (verifyPrivateHlsPath(uri, secret, md5, expiresAtSec, nowSec)) {
    return true
  }
  const slash = uri.lastIndexOf('/')
  if (slash <= 0) return false
  const dir = uri.slice(0, slash)
  for (const name of PLAYLIST_BASENAMES) {
    if (verifyPrivateHlsPath(`${dir}/${name}`, secret, md5, expiresAtSec, nowSec)) {
      return true
    }
  }
  return false
}

/** First path segment after an optional `/hls-live` prefix (channel slug). */
export function privateHlsSlugFromPath(requestPath: string): string | null {
  const uri = requestPath.startsWith('/') ? requestPath : `/${requestPath}`
  const parts = uri.split('/').filter(Boolean)
  if (parts.length === 0) return null
  if (parts[0] === 'hls-live') {
    return parts[1] ?? null
  }
  return parts[0] ?? null
}

export function signPrivateHlsUrl(
  playlistUrl: string,
  secret: string,
  ttlSec: number = PRIVATE_HLS_DEFAULT_TTL_SEC,
  nowMs: number = Date.now(),
): string {
  const url = new URL(playlistUrl)
  const expiresAtSec = Math.floor(nowMs / 1000) + ttlSec
  const md5 = signPrivateHlsPath(url.pathname, secret, expiresAtSec)
  url.searchParams.set('md5', md5)
  url.searchParams.set('expires', String(expiresAtSec))
  return url.toString()
}

/**
 * Append `md5` + `expires` to relative (and same-origin absolute) URI lines in
 * an HLS playlist body so segment GETs share the playlist signature window.
 * Leaves `#` tags and foreign absolute URLs alone.
 */
export function stampPrivateHlsPlaylistBody(
  body: string,
  md5: string,
  expiresAtSec: number,
): string {
  const stamp = `md5=${encodeURIComponent(md5)}&expires=${expiresAtSec}`
  return body
    .split('\n')
    .map((line) => {
      const trimmed = line.trimEnd()
      if (!trimmed || trimmed.startsWith('#')) return line
      if (/^https?:\/\//i.test(trimmed) && !trimmed.includes('?')) {
        // Absolute same-host segment URLs still need the query; foreign CDNs
        // are left alone (they are not on our signed mount).
        return `${trimmed}?${stamp}`
      }
      if (/^https?:\/\//i.test(trimmed)) return line
      if (trimmed.includes('?')) {
        return `${trimmed}&${stamp}`
      }
      return `${trimmed}?${stamp}`
    })
    .join('\n')
}
