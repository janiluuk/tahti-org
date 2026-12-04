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
