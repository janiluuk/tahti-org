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
