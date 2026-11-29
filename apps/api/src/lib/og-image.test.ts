// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect } from 'vitest'
import { config } from '../config.js'
import {
  isCrawlerSafeImage,
  ogImageForPage,
  ogImageMimeType,
  ogImageRedirectTarget,
  pickOgImageSource,
  publicOgImage,
  siteOgImageUrl,
  stableOgImageUrl,
} from './og-image.js'

describe('og-image', () => {
  it('rejects WebP, SVG and AVIF, accepts JPEG/PNG and extensionless URLs', () => {
    expect(isCrawlerSafeImage('https://tahti.live/artwork-presets/artwork-14.webp')).toBe(false)
    expect(isCrawlerSafeImage('releases/a/cover.svg')).toBe(false)
    expect(isCrawlerSafeImage('https://cdn.example/x.AVIF?sig=1')).toBe(false)
    expect(isCrawlerSafeImage('https://cdn.example/a.jpg?X-Amz-Expires=3600')).toBe(true)
    expect(isCrawlerSafeImage('https://cdn.example/a.png')).toBe(true)
    expect(isCrawlerSafeImage('https://i.scdn.co/image/ab67616d0000b273')).toBe(true)
  })

  it('maps raster extensions to MIME types', () => {
    expect(ogImageMimeType('a/b/cover.JPG')).toBe('image/jpeg')
    expect(ogImageMimeType('https://x/y.png?z=1')).toBe('image/png')
    expect(ogImageMimeType('https://x/y')).toBeNull()
  })

  it('picks the first crawler-safe candidate', () => {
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
    expect(pickOgImageSource([undefined, 'https://x/a.webp'])).toBeNull()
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

  it('builds og:image from public URLs, skipping WebP for the site image', () => {
    expect(publicOgImage(['https://x/a.webp', null, 'https://x/b.gif'])).toEqual({
      url: 'https://x/b.gif',
      type: 'image/gif',
    })
    expect(publicOgImage(['/artwork-presets/artwork-14.webp'])).toEqual({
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
