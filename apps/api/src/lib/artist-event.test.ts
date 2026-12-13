// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import { serializeArtistEvent, type ArtistEventRow } from './artist-event.js'

const BASE_ROW: ArtistEventRow = {
  id: 'evt-1',
  title: 'Night set',
  description: 'Late techno',
  place: 'Kaiku',
  location: 'Helsinki',
  eventUrl: 'https://kaiku.example',
  ticketUrl: 'https://biletti.fi/e/night',
  imageUrl: null,
  startAt: new Date('2026-12-20T21:00:00.000Z'),
  endAt: null,
  timezone: 'Europe/Helsinki',
  visibility: 'PUBLIC',
  status: 'PUBLISHED',
  publishedAt: new Date('2026-12-10T10:00:00.000Z'),
}

describe('serializeArtistEvent', () => {
  it('includes priceText and isFree when present', () => {
    const paid = serializeArtistEvent({ ...BASE_ROW, priceText: '18 €', isFree: false })
    expect(paid.priceText).toBe('18 €')
    expect(paid.isFree).toBe(false)

    const free = serializeArtistEvent({ ...BASE_ROW, priceText: null, isFree: true })
    expect(free.priceText).toBeNull()
    expect(free.isFree).toBe(true)

    const unknown = serializeArtistEvent(BASE_ROW)
    expect(unknown.priceText).toBeNull()
    expect(unknown.isFree).toBeNull()
  })
})
