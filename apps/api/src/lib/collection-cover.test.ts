// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterEach, describe, it, expect } from 'vitest'
import {
  collectionCoverUploadPrefix,
  collectionCoverUploadPrefixes,
  isPubliclyServedCoverKey,
  resolveCollectionCover,
  resolveCollectionCoverUrl,
} from './collection-cover.js'
import { config } from '../config.js'

const mutableMinio = config.minio as { publicCollectionCovers: boolean }

describe('resolveCollectionCoverUrl', () => {
  it('presigns when coverKey is set, ignoring coverUrl', async () => {
    const url = await resolveCollectionCoverUrl({
      coverUrl: 'https://stale.example.com/old.jpg',
      coverKey: 'collections/artist/slug/cover-abc.jpg',
    })
    expect(url).toContain('collections/artist/slug/cover-abc.jpg')
    expect(url).not.toBe('https://stale.example.com/old.jpg')
  })

  it('derives the key from a legacy coverUrl pointing at our own bucket', async () => {
    const legacyUrl = `${config.minio.publicEndpoint}/${config.minio.bucket}/collections/artist/slug/cover-legacy.jpg`
    const url = await resolveCollectionCoverUrl({ coverUrl: legacyUrl, coverKey: null })
    expect(url).toContain('collections/artist/slug/cover-legacy.jpg')
    // A presigned URL always carries query-string auth params — confirms this went
    // through presignedGetUrl rather than returning the legacy URL unchanged.
    expect(url).not.toBe(legacyUrl)
  })

  it('passes through an external URL unchanged', async () => {
    const url = await resolveCollectionCoverUrl({
      coverUrl: 'https://cdn.example.com/external-cover.jpg',
      coverKey: null,
    })
    expect(url).toBe('https://cdn.example.com/external-cover.jpg')
  })

  it('returns null when neither is set', async () => {
    const url = await resolveCollectionCoverUrl({ coverUrl: null, coverKey: null })
    expect(url).toBeNull()
  })
})

describe('resolveCollectionCover', () => {
  it('adds a presigned 640 px copy for a stored raster cover', async () => {
    const cover = await resolveCollectionCover({
      coverUrl: null,
      coverKey: 'collections/artist/slug/cover-abc.png',
    })
    expect(cover.coverUrl).toContain('collections/artist/slug/cover-abc.png?')
    expect(cover.coverThumbUrl).toContain('collections/artist/slug/cover-abc.png.w640.webp?')
    expect(cover.coverThumbUrl).toMatch(/X-Amz-Signature=/)
  })

  it('has no copy for an SVG cover', async () => {
    const cover = await resolveCollectionCover({
      coverUrl: null,
      coverKey: 'collections/artist/slug/cover-abc.svg',
    })
    expect(cover.coverUrl).toContain('cover-abc.svg')
    expect(cover.coverThumbUrl).toBeNull()
  })

  it('has no copy for an external URL', async () => {
    const cover = await resolveCollectionCover({
      coverUrl: 'https://cdn.example.com/external-cover.jpg',
      coverKey: null,
    })
    expect(cover).toEqual({
      coverUrl: 'https://cdn.example.com/external-cover.jpg',
      coverThumbUrl: null,
    })
  })
})

describe('public collection covers', () => {
  const publicKey = 'public-collection-covers/artist/slug/cover-abc.png'
  const publicBase = `${config.minio.publicEndpoint.replace(/\/$/, '')}/${config.minio.bucket}`

  afterEach(() => {
    mutableMinio.publicCollectionCovers = false
  })

  it('presigns a public-prefix cover while the flag is off', async () => {
    const url = await resolveCollectionCoverUrl({
      coverUrl: null,
      coverKey: publicKey,
      isPublic: true,
    })
    expect(url).toMatch(/X-Amz-Signature=/)
  })

  it('serves a plain, stable public URL for a public collection when the flag is on', async () => {
    mutableMinio.publicCollectionCovers = true
    const source = { coverUrl: null, coverKey: publicKey, isPublic: true }
    const first = await resolveCollectionCoverUrl(source)
    const second = await resolveCollectionCoverUrl(source)
    expect(first).toBe(`${publicBase}/${publicKey}`)
    expect(second).toBe(first)
    expect(first).not.toContain('?')
  })

  it('returns a plain public 640 px copy URL', async () => {
    mutableMinio.publicCollectionCovers = true
    const cover = await resolveCollectionCover({
      coverUrl: null,
      coverKey: publicKey,
      isPublic: true,
    })
    expect(cover.coverUrl).toBe(`${publicBase}/${publicKey}`)
    expect(cover.coverThumbUrl).toBe(`${publicBase}/${publicKey}.w640.webp`)
  })

  it('has no copy URL for a public SVG cover', async () => {
    mutableMinio.publicCollectionCovers = true
    const cover = await resolveCollectionCover({
      coverUrl: null,
      coverKey: 'public-collection-covers/artist/slug/cover-abc.svg',
      isPublic: true,
    })
    expect(cover.coverUrl).toBe(`${publicBase}/public-collection-covers/artist/slug/cover-abc.svg`)
    expect(cover.coverThumbUrl).toBeNull()
  })

  it('still presigns when the collection is private or visibility is unknown', async () => {
    mutableMinio.publicCollectionCovers = true
    const hidden = await resolveCollectionCoverUrl({
      coverUrl: null,
      coverKey: publicKey,
      isPublic: false,
    })
    const unknown = await resolveCollectionCoverUrl({ coverUrl: null, coverKey: publicKey })
    expect(hidden).toMatch(/X-Amz-Signature=/)
    expect(unknown).toMatch(/X-Amz-Signature=/)
  })

  it('keeps presigning covers outside the public prefix', async () => {
    mutableMinio.publicCollectionCovers = true
    const url = await resolveCollectionCoverUrl({
      coverUrl: null,
      coverKey: 'collections/artist/slug/cover-abc.png',
      isPublic: true,
    })
    expect(url).toMatch(/X-Amz-Signature=/)
  })

  it('picks the upload prefix from the flag and the collection visibility', () => {
    expect(collectionCoverUploadPrefix('artist', 'slug', true)).toBe('collections/artist/slug/')
    mutableMinio.publicCollectionCovers = true
    expect(collectionCoverUploadPrefix('artist', 'slug', true)).toBe(
      'public-collection-covers/artist/slug/',
    )
    expect(collectionCoverUploadPrefix('artist', 'slug', false)).toBe('collections/artist/slug/')
    expect(collectionCoverUploadPrefixes('artist', 'slug')).toEqual([
      'collections/artist/slug/',
      'public-collection-covers/artist/slug/',
    ])
  })

  it('isPubliclyServedCoverKey needs flag, public prefix and a public collection', () => {
    expect(isPubliclyServedCoverKey(publicKey, true)).toBe(false)
    mutableMinio.publicCollectionCovers = true
    expect(isPubliclyServedCoverKey(publicKey, true)).toBe(true)
    expect(isPubliclyServedCoverKey(publicKey, false)).toBe(false)
    expect(isPubliclyServedCoverKey(publicKey, undefined)).toBe(false)
    expect(isPubliclyServedCoverKey('collections/a/b/c.png', true)).toBe(false)
  })
})
