// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import { resolveReleaseArtwork } from './release-artwork.js'

describe('resolveReleaseArtwork', () => {
  it('presigns the artwork and its 640 px copy', async () => {
    const art = await resolveReleaseArtwork({
      artworkUrl: null,
      artworkKey: 'releases/artist/r1/artwork-abc.jpg',
    })
    expect(art.artworkUrl).toContain('releases/artist/r1/artwork-abc.jpg?')
    expect(art.artworkThumbUrl).toContain('releases/artist/r1/artwork-abc.jpg.w640.webp?')
  })

  it('passes an external URL through with no copy', async () => {
    expect(
      await resolveReleaseArtwork({ artworkUrl: 'https://example.com/a.jpg', artworkKey: null }),
    ).toEqual({ artworkUrl: 'https://example.com/a.jpg', artworkThumbUrl: null })
  })
})
