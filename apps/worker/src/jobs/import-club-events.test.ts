// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import {
  isoWeek,
  klubitusEventPaths,
  klubitusLineup,
  klubitusWeekUrls,
  parseKlubitusEvent,
  placeEvents,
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
    expect(toKonekellariEvent(night(), VENUES)!.lineup).toEqual([
      { name: 'Papa Chilly' },
      { name: 'Thoma' },
    ])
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
        latitude: 61.50461,
        longitude: 23.71173,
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
      user: {
        findUnique: vi.fn().mockResolvedValue({ id: 'host' }),
        findMany: vi.fn().mockResolvedValue([{ username: 'thoma', displayName: 'Thoma' }]),
      },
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

describe('placeEvents', () => {
  const fields = () => toKonekellariEvent(night(), VENUES)!
  const prismaWith = (rows: unknown[]) => ({
    artistEvent: { findMany: vi.fn().mockResolvedValue(rows) },
  })

  it('reuses the position of an earlier listing at the same place', async () => {
    const event = { id: '1', fields: fields(), address: 'Torikatu 1, Lahti' }
    const fetchText = vi.fn()
    const prisma = prismaWith([
      { place: 'Ravintola Torvi', location: 'Lahti', latitude: 60.98, longitude: 25.66 },
    ])
    expect(await placeEvents(prisma as never, [event], fetchText)).toBe(1)
    expect(event.fields).toMatchObject({ latitude: 60.98, longitude: 25.66 })
    expect(fetchText).not.toHaveBeenCalled()
  })

  it('geocodes an address once per place and ignores points outside Finland', async () => {
    const a = { id: '1', fields: fields(), address: 'Torikatu 1, Lahti' }
    const b = { id: '2', fields: fields(), address: 'Torikatu 1, Lahti' }
    const fetchText = vi.fn().mockResolvedValue(JSON.stringify([{ lat: '60.98', lon: '25.66' }]))
    expect(await placeEvents(prismaWith([]) as never, [a, b], fetchText, async () => {})).toBe(2)
    expect(fetchText).toHaveBeenCalledTimes(1)
    expect(fetchText.mock.calls[0]![0]).toContain('nominatim.openstreetmap.org')
    expect(b.fields).toMatchObject({ latitude: 60.98, longitude: 25.66 })

    const far = { id: '3', fields: { ...fields(), place: 'Elsewhere' }, address: 'Main St 1' }
    fetchText.mockResolvedValue(JSON.stringify([{ lat: '40.7', lon: '-74.0' }]))
    expect(await placeEvents(prismaWith([]) as never, [far], fetchText, async () => {})).toBe(0)
    expect(far.fields.latitude).toBeNull()
  })
})

describe('klubitusLineup', () => {
  it('reads the name lines from the fixture, splitting b2b pairs and dropping tags', () => {
    const html = fixture('klubitus-event-2026-12-12.html')
    const body = /<article>([\s\S]*?)<\/article>/.exec(html)?.[1] ?? ''
    expect(klubitusLineup(body)).toEqual([
      'H3PO',
      'Stak Etop',
      'Nilkki6000',
      'Danacat',
      'Reactor4',
      'The Finnishing Dutch',
      'White Cough',
      'Avaruussetä',
    ])
  })

  it('takes names under weekday and lineup headers, skipping the title and a tagline', () => {
    const body = [
      'Club Night<br />',
      'Monthly club for vinyl lovers<br />',
      'DJ Random<br />',
      'Akim<br />',
      '<br />',
      'Line up:<br />',
      'FRIDAY<br />',
      '- Kyrist (UK)<br />',
      'Askel &amp; Elere [Label, FI]<br />',
      '<br />',
      'Ovet 22, liput 10 €<br />',
      'Humalistonkatu 8<br />',
    ].join('\n')
    expect(klubitusLineup(body, 'Club Night')).toEqual([
      'DJ Random',
      'Akim',
      'Kyrist',
      'Askel & Elere',
    ])
  })

  it('never turns prose into names', () => {
    const body =
      'Fiiliksen pikkujoulut tanssitaan tänä vuonna Galleria Loivassa!<br />\n<br />\nMusiikki hoituu kuten aina, omien seppien toimesta<br />\nEi muuta kuin piippalakki päähän'
    expect(klubitusLineup(body)).toEqual([])
  })
})
