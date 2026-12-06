// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect } from 'vitest'
import { config } from '../config.js'
import {
  isCrawlerSafeImage,
  isUsableOgImage,
  ogImageForPage,
  ogImageMimeType,
  ogImageRedirectTarget,
  pickOgImageSource,
  publicOgImage,
  siteOgImageUrl,
  stableOgImageUrl,
} from './og-image.js'

describe('og-image', () => {
  it('prefers JPEG/PNG, allows WebP as usable, rejects SVG and AVIF', () => {
    expect(isCrawlerSafeImage('https://tahti.live/artwork-presets/artwork-14.webp')).toBe(false)
    expect(isUsableOgImage('https://tahti.live/artwork-presets/artwork-14.webp')).toBe(true)
    expect(isCrawlerSafeImage('releases/a/cover.svg')).toBe(false)
    expect(isUsableOgImage('releases/a/cover.svg')).toBe(false)
    expect(isCrawlerSafeImage('https://cdn.example/x.AVIF?sig=1')).toBe(false)
    expect(isUsableOgImage('https://cdn.example/x.AVIF?sig=1')).toBe(false)
    expect(isCrawlerSafeImage('https://cdn.example/a.jpg?X-Amz-Expires=3600')).toBe(true)
    expect(isCrawlerSafeImage('https://cdn.example/a.png')).toBe(true)
    expect(isCrawlerSafeImage('https://i.scdn.co/image/ab67616d0000b273')).toBe(true)
  })

  it('maps raster extensions to MIME types', () => {
    expect(ogImageMimeType('a/b/cover.JPG')).toBe('image/jpeg')
    expect(ogImageMimeType('https://x/y.png?z=1')).toBe('image/png')
    expect(ogImageMimeType('https://x/y.webp')).toBe('image/webp')
    expect(ogImageMimeType('https://x/y')).toBeNull()
  })

  it('picks preferred raster first, then WebP', () => {
    expect(
      pickOgImageSource([
        null,
        { key: 'releases/r/cover.svg' },
        'https://x/a.webp',
        'https://x/b.jpg',
      ]),
    ).toEqual({ url: 'https://x/b.jpg' })
    expect(pickOgImageSource([{ key: 'collections/c/cover.png' }])).toEqual({
      key: 'collections/c/cover.png',
    })
    expect(pickOgImageSource([undefined, 'https://x/a.webp'])).toEqual({ url: 'https://x/a.webp' })
    expect(pickOgImageSource([{ key: 'releases/r/cover.svg' }])).toBeNull()
  })

  it('puts bucket objects behind the stable route and falls back to the site image', () => {
    const stable = stableOgImageUrl('collection', 'my-mix')
    expect(stable).toBe(`${config.apiUrl.replace(/\/$/, '')}/api/og/image/collection/my-mix`)
    expect(ogImageForPage({ key: 'collections/c/cover.jpg' }, stable)).toEqual({
      url: stable,
      type: 'image/jpeg',
    })
    expect(ogImageForPage({ url: '/artwork-presets/a.png' }, stable).url).toMatch(
      /^https?:\/\/[^/]+\/artwork-presets\/a\.png$/,
    )
    expect(ogImageForPage(null, stable)).toEqual({ url: siteOgImageUrl(), type: 'image/png' })
    expect(siteOgImageUrl()).toMatch(/\/og-image\.png$/)
  })

  it('builds og:image from public URLs, preferring raster then WebP', () => {
    expect(publicOgImage(['https://x/a.webp', null, 'https://x/b.gif'])).toEqual({
      url: 'https://x/b.gif',
      type: 'image/gif',
    })
    expect(publicOgImage(['/artwork-presets/artwork-14.webp'])).toEqual({
      url: expect.stringMatching(/\/artwork-presets\/artwork-14\.webp$/),
      type: 'image/webp',
    })
    expect(publicOgImage(['releases/r/cover.svg', null])).toEqual({
      url: siteOgImageUrl(),
      type: 'image/png',
    })
  })

  it('redirects bucket objects to a fresh presigned URL', async () => {
    const target = await ogImageRedirectTarget({ key: 'collections/c/cover.jpg' })
    expect(target).toContain('collections/c/cover.jpg')
    expect(target).toContain('X-Amz-Expires=3600')
    expect(await ogImageRedirectTarget(null)).toBe(siteOgImageUrl())
  })
})
