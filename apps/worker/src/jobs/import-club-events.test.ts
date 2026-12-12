// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import {
  isoWeek,
  klubitusEventPaths,
  klubitusWeekUrls,
  parseKlubitusEvent,
  processImportClubEventsJob,
  toKonekellariEvent,
  type KonekellariEvent,
} from './import-club-events.js'

const fixture = (name: string) =>
  readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8')
const NOW = new Date('2026-12-12T10:00:00Z')
const VENUES = new Map([['14868', { id: 14868, name: 'Ravintola Torvi', city: 'Lahti' }]])
const night = (patch: Partial<KonekellariEvent> = {}): KonekellariEvent => ({
  id: 14875,
  slug: 'psy-night-xvii',
  title: 'PSY NIGHT XVII',
  start: '2026-12-19T21:00:00+02:00',
  end: null,
  venue_id: 14868,
  genres: ['Psytrance', 'Techno'],
  price_text: '10€ ovelta',
  ticket_url: null,
  image: { src: 'https://i0.wp.com/konekellari.fi/psy.jpg' },
  lineup: [{ name: 'Papa Chilly' }, { name: 'Thoma' }],
  description_html: '<p>Psy all night &amp; more</p>',
  ...patch,
})

describe('Konekellari', () => {
  it('maps a night with its venue, lineup and a link to its Konekellari page', () => {
    expect(toKonekellariEvent(night(), VENUES)).toMatchObject({
      title: 'PSY NIGHT XVII',
      place: 'Ravintola Torvi',
      location: 'Lahti',
      eventUrl: 'https://konekellari.fi/tapahtuma/psy-night-xvii/',
      imageUrl: 'https://i0.wp.com/konekellari.fi/psy.jpg',
      startAt: new Date('2026-12-19T19:00:00Z'),
    })
    expect(toKonekellariEvent(night(), VENUES)!.description).toContain('Lineup: Papa Chilly, Thoma')
  })

  it('skips a night without a venue', () => {
    expect(toKonekellariEvent(night({ venue_id: null }), VENUES)).toBeNull()
  })
})

describe('Klubitus', () => {
  it('lists the week pages ahead by ISO week', () => {
    expect(isoWeek(new Date('2027-01-01T12:00:00Z'))).toEqual({ year: 2026, week: 53 })
    expect(klubitusWeekUrls(NOW, 2)).toEqual([
      'https://klubitus.org/events/2026/week/50',
      'https://klubitus.org/events/2026/week/51',
    ])
  })

  it('reads event links from the main column only', () => {
    const paths = klubitusEventPaths(fixture('klubitus-week-2026-12-12.html'))
    expect(paths).toContain('/event/39861-fiilis-we-love-pikkujoulut-2026')
    expect(paths).not.toContain('/event/39866-alkucore')
  })

  it('parses an event page and links back to it', () => {
    const event = parseKlubitusEvent(
      fixture('klubitus-event-2026-12-12.html'),
      '/event/39866-alkucore',
    )
    expect(event).toMatchObject({
      id: '39866',
      fields: {
        title: 'Alkucore',
        place: 'Vastavirta-klubi',
        location: 'Tampere',
        eventUrl: 'https://klubitus.org/event/39866-alkucore',
        imageUrl: 'https://images.klubitus.org/00/01/37/79643_KOC77hrB.jpg',
        startAt: new Date('2027-01-01T19:30:00Z'),
        endAt: new Date('2027-01-02T01:30:00Z'),
      },
    })
    expect(event!.fields!.description).toContain('White Cough')
  })

  it('leaves out events with an age limit under 15', () => {
    const page = fixture('klubitus-event-2026-12-12.html').replace(
      'Age limit: <strong>18',
      'Age limit: <strong>7',
    )
    expect(parseKlubitusEvent(page, '/event/39866-alkucore')!.fields).toBeNull()
  })
})

describe('processImportClubEventsJob', () => {
  it('imports both sources and keeps going when one fails', async () => {
    const prisma = {
      user: { findUnique: vi.fn().mockResolvedValue({ id: 'host' }) },
      artistEvent: {
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({}),
        update: vi.fn(),
      },
    }
    const fetchText = vi.fn(async (url: string) => {
      if (url.endsWith('/events')) return JSON.stringify([night()])
      if (url.endsWith('/venues')) return JSON.stringify([...VENUES.values()])
      throw new Error('HTTP 503')
    })
    const result = await processImportClubEventsJob(prisma as never, NOW, fetchText)
    expect(result.konekellari).toMatchObject({ fetched: 1, imported: 1, failed: false })
    expect(result.klubitus.failed).toBe(true)
    expect(prisma.artistEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        externalSource: 'konekellari',
        externalId: '14875',
        userId: 'host',
      }),
    })
  })
})
