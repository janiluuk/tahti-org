// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import {
  BILETTI_CATEGORY_PATHS,
  bilettiEventPrice,
  bilettiEvents,
  bilettiPayloadEvents,
  bilettiTicketStatus,
  toBilettiEvent,
} from './biletti-events.js'

const fixture = readFileSync(
  new URL('./__fixtures__/biletti-klubi-2026-12-12.html', import.meta.url),
  'utf8',
)

describe('biletti.fi', () => {
  it('reads the events embedded in a category page', () => {
    const events = bilettiPayloadEvents(fixture)
    expect(events.length).toBeGreaterThanOrEqual(8)
    const carbon = events.find((event) => event.slug === 'carbon-based-the-end-lahti')
    expect(carbon).toMatchObject({ venue_city: 'Lahti', age_limit: 18, soldOut: false })
  })

  it('maps an event to a listing linking to its Biletti page with ticket state', () => {
    const carbon = bilettiPayloadEvents(fixture).find(
      (event) => event.slug === 'carbon-based-the-end-lahti',
    )!
    const listing = toBilettiEvent(carbon)!
    expect(listing.fields).toMatchObject({
      title: 'Carbon Based - The End',
      location: 'Lahti',
      eventUrl: 'https://biletti.fi/e/carbon-based-the-end-lahti',
      ticketUrl: 'https://biletti.fi/e/carbon-based-the-end-lahti',
      ticketStatus: 'ON_SALE',
      isFree: false,
      priceText: '22 €',
    })
    expect(listing.fields!.imageUrl).toMatch(/^https:\/\/assets\.biletti\.fi\/prod\/events\//)
    expect(listing.address).toContain('Lahti')
  })

  it('tells sold out, not yet on sale and free events apart', () => {
    expect(bilettiTicketStatus({ soldOut: true }).ticketStatus).toBe('SOLD_OUT')
    expect(
      bilettiTicketStatus({
        ticketSaleIsStarting: { upcoming: true, saleStarts: '2027-01-10T10:00:00.000000Z' },
      }),
    ).toEqual({
      ticketStatus: 'NOT_YET',
      ticketSaleStartsAt: new Date('2027-01-10T10:00:00.000Z'),
    })
    expect(bilettiTicketStatus({ freeEvent: true }).ticketStatus).toBeNull()
  })

  it('extracts structured prices and free events from biletti fields', () => {
    expect(bilettiEventPrice({ freeEvent: true })).toEqual({ isFree: true, priceText: null })
    expect(bilettiEventPrice({ tickets_starting: '17.50' })).toEqual({
      isFree: false,
      priceText: '17.50 €',
    })
    expect(bilettiEventPrice({ tickets_starting: '22.00' })).toEqual({
      isFree: false,
      priceText: '22 €',
    })
    expect(bilettiEventPrice({ tickets_starting: '0.00' })).toEqual({
      isFree: true,
      priceText: null,
    })
    expect(bilettiEventPrice({})).toEqual({ isFree: null, priceText: null })
  })

  it('leaves out events under 15', () => {
    const listing = toBilettiEvent({
      uuid: 'u1',
      slug: 'kids-disco',
      name: { fi: 'Disco' },
      venue_name: 'Talo',
      venue_city: 'Espoo',
      start_time: '2027-01-10T10:00:00.000000Z',
      age_limit: 7,
    })
    expect(listing?.fields).toBeNull()
  })

  it('reads only the music category pages on biletti.fi itself', async () => {
    const fetchText = vi.fn(async (_url: string) => fixture)
    const events = await bilettiEvents(fetchText)
    expect(fetchText.mock.calls.map(([url]) => url)).toEqual(
      BILETTI_CATEGORY_PATHS.map((path) => `https://biletti.fi${path}`),
    )
    expect(new Set(events.map((event) => event.id)).size).toBe(events.length)
  })
})
