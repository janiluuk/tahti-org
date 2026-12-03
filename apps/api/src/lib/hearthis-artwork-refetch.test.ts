// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import { hasPlaceholderBanner, planArtworkRefetch } from './hearthis-artwork-refetch.js'

describe('hasPlaceholderBanner', () => {
  it('treats missing banners and presets as placeholders', () => {
    expect(hasPlaceholderBanner(null)).toBe(true)
    expect(hasPlaceholderBanner('  ')).toBe(true)
    expect(hasPlaceholderBanner('https://tahti.live/artwork/artwork-05.webp')).toBe(true)
    expect(hasPlaceholderBanner('/artwork/artwork-15.webp?v=2')).toBe(true)
  })

  it('keeps real artwork', () => {
    expect(hasPlaceholderBanner('https://img.hearthis.at/a/b.jpg')).toBe(false)
    expect(hasPlaceholderBanner('https://tahti.live/media/sound/x/banner-abc.webp')).toBe(false)
  })
})

describe('planArtworkRefetch', () => {
  const base = { embedSourceUrl: 'https://hearthis.at/yaniho/set/' }

  it('updates placeholder banners that hearthis.at has art for', () => {
    const { updates, skipped } = planArtworkRefetch(
      [
        { ...base, id: 'a', title: 'A', bannerUrl: '/artwork/artwork-03.webp' },
        { ...base, id: 'b', title: 'B', bannerUrl: null },
        { ...base, id: 'c', title: 'C', bannerUrl: 'https://img.hearthis.at/c.jpg' },
        { ...base, id: 'd', title: 'D', bannerUrl: null },
        { id: 'e', title: 'E', bannerUrl: null, embedSourceUrl: null },
      ],
      new Map([
        ['a', 'https://img.hearthis.at/a.jpg'],
        ['b', 'https://img.hearthis.at/b.jpg'],
        ['c', 'https://img.hearthis.at/c2.jpg'],
        ['d', null],
      ]),
    )
    expect(updates.map((u) => [u.soundId, u.to])).toEqual([
      ['a', 'https://img.hearthis.at/a.jpg'],
      ['b', 'https://img.hearthis.at/b.jpg'],
    ])
    expect(skipped).toEqual(['D'])
  })
})
