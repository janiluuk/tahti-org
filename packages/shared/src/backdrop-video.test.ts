// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import {
  BACKDROP_VIDEO_HEIGHTS,
  backdropVideoPosterKey,
  backdropVideoRenditionKey,
  isBackdropVideoRenditionKey,
  isVideoKey,
} from './backdrop-video.js'

const ORIGINAL = 'channel-backdrops/artist/AbC_12-xyz.mp4'

describe('backdrop video keys', () => {
  it('derives rendition and poster keys from the original key', () => {
    expect(BACKDROP_VIDEO_HEIGHTS).toEqual([720, 1080])
    expect(backdropVideoRenditionKey(ORIGINAL, 720)).toBe(`${ORIGINAL}.h720.mp4`)
    expect(backdropVideoRenditionKey(ORIGINAL, 1080)).toBe(`${ORIGINAL}.h1080.mp4`)
    expect(backdropVideoPosterKey(ORIGINAL)).toBe(`${ORIGINAL}.poster.jpg`)
  })

  it('recognises derived keys as renditions, and originals as not', () => {
    for (const height of BACKDROP_VIDEO_HEIGHTS) {
      expect(isBackdropVideoRenditionKey(backdropVideoRenditionKey(ORIGINAL, height))).toBe(true)
    }
    expect(isBackdropVideoRenditionKey(backdropVideoPosterKey(ORIGINAL))).toBe(true)
    expect(isBackdropVideoRenditionKey(backdropVideoPosterKey('a/b/loop.MOV'))).toBe(true)
    expect(isBackdropVideoRenditionKey(ORIGINAL)).toBe(false)
    expect(isBackdropVideoRenditionKey('channel-backdrops/artist/bg.png')).toBe(false)
    expect(isBackdropVideoRenditionKey('channel-backdrops/artist/bg.png.poster.jpg')).toBe(false)
  })

  it('detects video keys by extension, case-insensitively', () => {
    for (const key of ['a/x.mp4', 'a/x.webm', 'a/x.MOV', 'a/x.m4v', 'a/x.Mp4']) {
      expect(isVideoKey(key)).toBe(true)
    }
    for (const key of ['a/x.png', 'a/x.jpg', 'a/x.gif', 'a/mp4', 'a/x.mp4.poster.jpg', 'a/x.mkv']) {
      expect(isVideoKey(key)).toBe(false)
    }
  })
})
