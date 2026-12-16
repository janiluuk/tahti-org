// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it, vi } from 'vitest'
import {
  icsDate,
  icsFeedUrls,
  icsSource,
  parseIcsEvents,
  processImportIcsEventsJob,
  splitIcsLocation,
  toIcsEvent,
} from './import-ics-events.js'

const NOW = new Date('2026-12-14T10:00:00Z')

const FEED = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'BEGIN:VTIMEZONE',
  'TZID:Europe/Helsinki',
  'BEGIN:STANDARD',
  'DTSTART:19701025T040000',
  'END:STANDARD',
  'END:VTIMEZONE',
  'BEGIN:VEVENT',
  'UID:night-1@venue.fi',
  'SUMMARY:Carbon Based Lifeforms\\, live',
  'DTSTART;TZID=Europe/Helsinki:20261220T210000',
  'DTEND;TZID=Europe/Helsinki:20261221T020000',
  'LOCATION:Tavastia\\, Urho Kekkosen katu 4-6\\, 00100 Helsinki',
  'URL:https://venue.fi/events/cbl',
  'DESCRIPTION:Ambient night.\\nDoors 20:00. This line is long enough that the',
  '  feed folds it.',
  'BEGIN:VALARM',
  'SUMMARY:Reminder',
  'END:VALARM',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:night-2@venue.fi',
  'SUMMARY:Called off',
  'STATUS:CANCELLED',
  'DTSTART:20261222T190000Z',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:night-3@venue.fi',
  'SUMMARY:No page for this one',
  'DTSTART:20261223T190000Z',
  'LOCATION:Kuudes Linja',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:past@venue.fi',
  'SUMMARY:Last week',
  'DTSTART:20261201T190000Z',
  'LOCATION:Kuudes Linja',
  'URL:https://venue.fi/events/past',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n')

describe('ICS feeds', () => {
  it('reads the feed list from the env, https and webcal only', () => {
    expect(
      icsFeedUrls(
        'https://a.fi/cal.ics, webcal://b.fi/feed\nhttp://c.fi/x.ics https://a.fi/cal.ics nonsense',
      ),
    ).toEqual(['https://a.fi/cal.ics', 'https://b.fi/feed'])
    expect(icsSource('https://www.venue.fi/cal.ics')).toMatch(/^ics:venue\.fi:[0-9a-f]{8}$/)
    expect(icsSource('https://venue.fi/a.ics')).not.toBe(icsSource('https://venue.fi/b.ics'))
  })

  it('parses events, unfolding lines and skipping nested alarms', () => {
    const events = parseIcsEvents(FEED)
    expect(events).toHaveLength(4)
    expect(events[0]!.SUMMARY!.value).toBe('Carbon Based Lifeforms\\, live')
    expect(events[0]!.DESCRIPTION!.value).toContain('that the feed folds it.')
    expect(events[0]!.DTSTART!.params.TZID).toBe('Europe/Helsinki')
  })

  it('reads UTC, Helsinki and all-day times', () => {
    expect(icsDate({ params: {}, value: '20261220T190000Z' })?.at.toISOString()).toBe(
      '2026-12-20T19:00:00.000Z',
    )
    expect(icsDate({ params: {}, value: '20260620T210000' })?.at.toISOString()).toBe(
      '2026-06-20T18:00:00.000Z',
    )
    expect(icsDate({ params: {}, value: '20261220' })).toEqual({
      at: new Date('2026-12-19T22:00:00.000Z'),
      allDay: true,
    })
    expect(icsDate({ params: {}, value: 'soon' })).toBeNull()
  })

  it('splits a location into venue and city', () => {
    expect(splitIcsLocation('Tavastia, Urho Kekkosen katu 4-6, 00100 Helsinki')).toEqual({
      place: 'Tavastia',
      city: 'Helsinki',
    })
    expect(splitIcsLocation('Kuudes Linja')).toEqual({ place: 'Kuudes Linja', city: '' })
    expect(splitIcsLocation('Ravintola Manala, Dagmarinkatu 2, Helsinki, FI')).toEqual({
      place: 'Ravintola Manala',
      city: 'Helsinki',
    })
    expect(splitIcsLocation('Bar Ö, Linnankatu 7, Turku, Finland')).toEqual({
      place: 'Bar Ö',
      city: 'Turku',
    })
    expect(splitIcsLocation('Klubi, Humalistonkatu 8 A')).toEqual({ place: 'Klubi', city: '' })
  })

  it('turns events into listings, cancellations and skips', () => {
    const [show, cancelled, noPage] = parseIcsEvents(FEED).map((event) => toIcsEvent(event))
    expect(show).toEqual({
      id: 'night-1@venue.fi',
      fields: expect.objectContaining({
        title: 'Carbon Based Lifeforms, live',
        place: 'Tavastia',
        location: 'Helsinki',
        eventUrl: 'https://venue.fi/events/cbl',
        startAt: new Date('2026-12-20T19:00:00.000Z'),
        endAt: new Date('2026-12-21T00:00:00.000Z'),
      }),
    })
    expect(show!.fields!.description).toContain('Doors 20:00.')
    expect(cancelled).toEqual({ id: 'night-2@venue.fi', cancelled: true, fields: null })
    expect(noPage).toEqual({ id: 'night-3@venue.fi', fields: null })
  })

  it('imports upcoming events per feed and keeps going when one fails', async () => {
    const prisma = {
      user: {
        findUnique: vi.fn().mockResolvedValue({ id: 'host' }),
        findMany: vi.fn().mockResolvedValue([]),
      },
      artistEvent: {
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({}),
        update: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    }
    const fetchText = vi.fn(async (url: string) => {
      if (url === 'https://venue.fi/cal.ics') return FEED
      throw new Error('HTTP 404')
    })
    const result = await processImportIcsEventsJob(prisma as never, NOW, fetchText, [
      'https://venue.fi/cal.ics',
      'https://gone.fi/cal.ics',
    ])
    expect(result.feeds[0]).toMatchObject({ feed: 'venue.fi', fetched: 3, failed: false })
    expect(result.feeds[1]).toMatchObject({ feed: 'gone.fi', failed: true })
    expect(prisma.artistEvent.create).toHaveBeenCalledTimes(1)
    expect(prisma.artistEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        externalSource: icsSource('https://venue.fi/cal.ics'),
        externalId: 'night-1@venue.fi',
        userId: 'host',
      }),
    })
  })

  it('does nothing without configured feeds', async () => {
    expect(await processImportIcsEventsJob({} as never, NOW, vi.fn(), [])).toEqual({ feeds: [] })
  })
})
