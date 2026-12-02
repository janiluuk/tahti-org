// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import {
  BACKDROP_VIDEO_HEIGHTS,
  backdropVideoOriginalOf,
  backgroundVideoKeyFromUrl,
  isBackgroundVideoOriginalKey,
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

describe('background video keys', () => {
  it('accepts videos under the background prefixes, not renditions or other paths', () => {
    expect(isBackgroundVideoOriginalKey(ORIGINAL)).toBe(true)
    expect(isBackgroundVideoOriginalKey('collections/artist/loop.webm')).toBe(true)
    expect(isBackgroundVideoOriginalKey('sound/artist/abc/bg.MOV')).toBe(true)
    expect(isBackgroundVideoOriginalKey(backdropVideoRenditionKey(ORIGINAL, 720))).toBe(false)
    expect(isBackgroundVideoOriginalKey('collections/artist/still.png')).toBe(false)
    expect(isBackgroundVideoOriginalKey('raw/artist/set.mp4')).toBe(false)
    expect(isBackgroundVideoOriginalKey('collections/loop.mp4')).toBe(false)
    expect(isBackgroundVideoOriginalKey('collections/a/../b/loop.mp4')).toBe(false)
  })

  it('reads the key from public and CDN URLs only', () => {
    expect(
      backgroundVideoKeyFromUrl('https://cdn.tahti.live/tahti/collections/a/loop.mp4', 'tahti'),
    ).toBe('collections/a/loop.mp4')
    expect(backgroundVideoKeyFromUrl('https://cdn.tahti.live/sound/a/b%20c.mp4', 'tahti')).toBe(
      'sound/a/b c.mp4',
    )
    expect(
      backgroundVideoKeyFromUrl(
        'https://m.example/tahti/collections/a/loop.mp4?X-Amz-Signature=1',
        'tahti',
      ),
    ).toBeNull()
    expect(backgroundVideoKeyFromUrl('https://www.youtube.com/watch?v=x', 'tahti')).toBeNull()
    expect(
      backgroundVideoKeyFromUrl('https://cdn.tahti.live/tahti/collections/a/still.jpg', 'tahti'),
    ).toBeNull()
    expect(backgroundVideoKeyFromUrl('not a url', 'tahti')).toBeNull()
    expect(backgroundVideoKeyFromUrl(null, 'tahti')).toBeNull()
  })

  it('maps renditions back to their original', () => {
    expect(backdropVideoOriginalOf(backdropVideoRenditionKey(ORIGINAL, 1080))).toBe(ORIGINAL)
    expect(backdropVideoOriginalOf(backdropVideoPosterKey(ORIGINAL))).toBe(ORIGINAL)
    expect(backdropVideoOriginalOf(ORIGINAL)).toBeNull()
  })
})
