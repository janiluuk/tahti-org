// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { fetchText } = vi.hoisted(() => ({ fetchText: vi.fn() }))
vi.mock('../lib/music-feeds.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/music-feeds.js')>()),
  fetchText,
}))

import {
  collapseMultiNightRuns,
  ESPOO_API_URL,
  ESPOO_EVENTS_SOURCE,
  fetchJsonWithRetry,
  HELSINKI_EVENTS_SOURCE,
  isNotAShow,
  linkedEventPrice,
  linkedEventsSources,
  processImportHelsinkiMusicEventsJob,
  rankCandidates,
  toImportedEvent,
  type Candidate,
  type LinkedEvent,
} from './import-helsinki-music-events.js'

const NOW = new Date('2026-11-24T12:00:00Z')
const HELSINKI_ONLY = linkedEventsSources({
  LINKED_EVENTS_DIVISIONS: 'helsinki',
  LINKED_EVENTS_ESPOO_API: 'off',
})
const KEYWORDS = ['yso:p1808', 'yso:p11185', 'yso:p24765']
const HEL = {
  apiUrl: 'https://api.hel.fi/linkedevents/v1/event/',
  eventPageUrl: 'https://tapahtumat.hel.fi/fi/events/',
  attribution: 'Lähde: Helsingin kaupungin tapahtumarajapinta (Linked Events), CC BY 4.0.',
}

// The tests written before imports went live check the draft flow; the
// publishing tests switch it back on.
beforeEach(() => {
  process.env.EVENTS_IMPORT_PUBLISH = 'off'
})
afterEach(() => {
  delete process.env.EVENTS_IMPORT_PUBLISH
})

function event(id: string, patch: Partial<LinkedEvent> = {}): LinkedEvent {
  return {
    id,
    name: { fi: `Konsertti ${id}` },
    short_description: { fi: '<p>Ilta täynnä musiikkia.</p>' },
    start_time: '2026-12-05T17:00:00Z',
    end_time: '2026-12-05T19:00:00Z',
    event_status: 'EventScheduled',
    super_event_type: null,
    info_url: { fi: `https://venue.example/${id}` },
    images: [{ url: `https://img.example/${id}.jpg` }],
    location: { name: { fi: 'Musiikkitalo' }, address_locality: { fi: 'Helsinki' } },
    ...patch,
  }
}

describe('linkedEventsSources', () => {
  it("defaults to music, concerts and gigs in Helsinki, Espoo and Vantaa plus Espoo's own API", () => {
    expect(linkedEventsSources({})).toEqual([
      {
        tag: 'linkedevents-helsinki',
        division: 'helsinki',
        keywords: KEYWORDS,
        locality: 'Helsinki',
        ...HEL,
      },
      {
        tag: 'linkedevents-espoo',
        division: 'espoo',
        keywords: KEYWORDS,
        locality: 'Espoo',
        ...HEL,
      },
      {
        tag: 'linkedevents-vantaa',
        division: 'vantaa',
        keywords: KEYWORDS,
        locality: 'Vantaa',
        ...HEL,
      },
      {
        tag: ESPOO_EVENTS_SOURCE,
        division: null,
        keywords: KEYWORDS,
        locality: 'Espoo',
        apiUrl: ESPOO_API_URL,
        eventPageUrl: 'https://www.espoo.fi/fi/tapahtumat/',
        attribution: 'Lähde: Espoon kaupungin tapahtumarajapinta (Linked Events), CC BY 4.0.',
      },
    ])
  })

  it('reads divisions and keywords from the environment', () => {
    const sources = linkedEventsSources({
      LINKED_EVENTS_DIVISIONS: 'Espoo, espoo,bad/value',
      LINKED_EVENTS_KEYWORDS: 'yso:p1808, yso:p11185',
      LINKED_EVENTS_ESPOO_API: 'off',
    })
    expect(sources).toEqual([
      {
        tag: 'linkedevents-espoo',
        division: 'espoo',
        keywords: ['yso:p1808', 'yso:p11185'],
        locality: 'Espoo',
        ...HEL,
      },
    ])
  })
})

describe('toImportedEvent', () => {
  it('keeps the venue position from Linked Events', () => {
    const at = (coordinates: number[]) =>
      toImportedEvent(
        event('pos', {
          location: { name: { fi: 'Tavastia' }, position: { coordinates } },
        } as Partial<LinkedEvent>),
      )
    expect(at([24.93, 60.17])).toMatchObject({ latitude: 60.17, longitude: 24.93 })
    expect(at([0, 0])).toMatchObject({ latitude: null, longitude: null })
  })

  it('maps a scheduled concert with attribution', () => {
    const fields = toImportedEvent(event('e1'))!
    expect(fields).toMatchObject({
      title: 'Konsertti e1',
      place: 'Musiikkitalo',
      location: 'Helsinki',
      eventUrl: 'https://venue.example/e1',
      imageUrl: 'https://img.example/e1.jpg',
      ticketUrl: null,
    })
    expect(fields.description).toContain('Ilta täynnä musiikkia.')
    expect(fields.description).toContain('CC BY 4.0')
  })

  it.each([
    ['a recurring series parent', { super_event_type: 'recurring' }],
    ['a cancelled event', { event_status: 'EventCancelled' }],
    ['a postponed event without a new date', { event_status: 'EventPostponed' }],
    ['an event without a place', { location: null }],
    ['an event without a start', { start_time: null }],
  ])('skips %s', (_label, patch) => {
    expect(toImportedEvent(event('x', patch as Partial<LinkedEvent>))).toBeNull()
  })

  it('imports a rescheduled event at its new time', () => {
    expect(toImportedEvent(event('moved', { event_status: 'EventRescheduled' }))).not.toBeNull()
  })

  it('takes the ticket page from the offers and the fallback town from the source', () => {
    const fields = toImportedEvent(
      event('e2', {
        offers: [{ info_url: { fi: '' } }, { info_url: { fi: 'https://tickets.example/e2' } }],
        location: { name: { fi: 'Sellosali' } },
      }),
      'Espoo',
    )!
    expect(fields.ticketUrl).toBe('https://tickets.example/e2')
    expect(fields.location).toBe('Espoo')
  })
})

const NO_CHANGES = {
  updated: 0,
  cancelled: 0,
  removed: 0,
  clutterRemoved: 0,
  published: 0,
  linkedToVenue: 0,
}

function row(externalId: string, patch: Record<string, unknown> = {}) {
  return {
    id: `row-${externalId}`,
    externalSource: HELSINKI_EVENTS_SOURCE,
    externalId,
    title: `Konsertti ${externalId}`,
    status: 'PUBLISHED',
    startAt: new Date('2026-12-05T17:00:00Z'),
    endAt: new Date('2026-12-05T19:00:00Z'),
    place: 'Musiikkitalo',
    location: 'Helsinki',
    ...patch,
  }
}

describe('processImportHelsinkiMusicEventsJob', () => {
  const findUnique = vi.fn()
  const findMany = vi.fn()
  const create = vi.fn()
  const update = vi.fn()
  const updateMany = vi.fn()
  const remove = vi.fn()
  const prisma = {
    user: { findUnique },
    venue: { findMany: vi.fn().mockResolvedValue([]) },
    artistEvent: { findMany, create, update, updateMany, delete: remove },
  } as never

  const page = (data: LinkedEvent[], next: string | null = null) => ({ data, meta: { next } })
  const run = (fetchJson: (url: string) => Promise<unknown> = fetchJsonWithRetry) =>
    processImportHelsinkiMusicEventsJob(prisma, NOW, fetchJson, HELSINKI_ONLY)

  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    findUnique.mockResolvedValue({ id: 'tahti-user' })
    findMany.mockResolvedValue([])
  })

  it('imports upcoming events as drafts hosted by the Tahti account', async () => {
    findMany.mockResolvedValue([row('known')])
    fetchText.mockResolvedValue(
      JSON.stringify(
        page([
          event('new'),
          event('known'),
          event('started', { start_time: '2026-11-01T10:00:00Z' }),
        ]),
      ),
    )

    const result = await run()

    expect(result).toEqual({
      imported: 1,
      skipped: 1,
      collapsed: 0,
      overCap: 0,
      ...NO_CHANGES,
      sources: { [HELSINKI_EVENTS_SOURCE]: { fetched: 2, imported: 1 } },
      hostMissing: false,
    })
    expect(fetchText.mock.calls[0]![0]).toContain('keyword=yso%3Ap1808')
    expect(fetchText.mock.calls[0]![0]).toContain('division=helsinki')
    expect(fetchText.mock.calls[0]![0]).toContain('super_event_type=none')
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'tahti-user',
        status: 'DRAFT',
        timezone: 'Europe/Helsinki',
        externalSource: HELSINKI_EVENTS_SOURCE,
        externalId: 'new',
      }),
    })
  })

  it('does nothing without the Tahti host account', async () => {
    findUnique.mockResolvedValue(null)
    const result = await run()
    expect(result).toMatchObject({ imported: 0, skipped: 0, ...NO_CHANGES, hostMissing: true })
    expect(fetchText).not.toHaveBeenCalled()
  })

  it('follows paging to the next page', async () => {
    const next = 'https://api.hel.fi/linkedevents/v1/event/?page=2'
    const fetchJson = vi
      .fn()
      .mockResolvedValueOnce(page([event('a')], next))
      .mockResolvedValueOnce(page([event('b')]))
    const result = await run(fetchJson)
    expect(fetchJson).toHaveBeenCalledTimes(2)
    expect(result.imported).toBe(2)
  })

  it('moves a rescheduled event instead of duplicating it', async () => {
    findMany.mockResolvedValue([row('moved')])
    const fetchJson = vi
      .fn()
      .mockResolvedValue(page([event('moved', { start_time: '2026-12-09T18:00:00Z' })]))
    const result = await run(fetchJson)
    expect(create).not.toHaveBeenCalled()
    expect(result).toMatchObject({ imported: 0, updated: 1 })
    expect(update).toHaveBeenCalledWith({
      where: { id: 'row-moved' },
      data: expect.objectContaining({ startAt: new Date('2026-12-09T18:00:00Z') }),
    })
    const data = update.mock.calls[0]![0].data
    expect(data).not.toHaveProperty('title')
    expect(data).not.toHaveProperty('description')
  })

  it('leaves an unchanged event alone', async () => {
    findMany.mockResolvedValue([row('same')])
    const fetchJson = vi.fn().mockResolvedValue(page([event('same')]))
    const result = await run(fetchJson)
    expect(update).not.toHaveBeenCalled()
    expect(result).toMatchObject(NO_CHANGES)
  })

  it('marks a published event cancelled and drops a cancelled draft', async () => {
    findMany.mockResolvedValue([row('pub'), row('draft', { status: 'DRAFT' })])
    const fetchJson = vi
      .fn()
      .mockResolvedValue(
        page([
          event('pub', { event_status: 'EventCancelled' }),
          event('draft', { event_status: 'EventCancelled' }),
        ]),
      )
    const result = await run(fetchJson)
    expect(update).toHaveBeenCalledWith({
      where: { id: 'row-pub' },
      data: { status: 'CANCELLED' },
    })
    expect(remove).toHaveBeenCalledWith({ where: { id: 'row-draft' } })
    expect(result).toMatchObject({ cancelled: 1, removed: 1 })
  })

  it('cancels a listing the city deleted, found by a single lookup', async () => {
    findMany.mockResolvedValue([row('gone', { startAt: new Date('2026-12-05T17:00:00Z') })])
    const fetchJson = vi
      .fn()
      .mockResolvedValueOnce(page([event('other', { start_time: '2026-12-20T17:00:00Z' })]))
      .mockRejectedValueOnce(new Error('HTTP 404'))
    const result = await run(fetchJson)
    expect(fetchJson.mock.calls[1]![0]).toContain('/event/gone/')
    expect(update).toHaveBeenCalledWith({
      where: { id: 'row-gone' },
      data: { status: 'CANCELLED' },
    })
    expect(result.cancelled).toBe(1)
  })

  it('keeps a listing when its lookup fails for another reason', async () => {
    findMany.mockResolvedValue([row('flaky')])
    const fetchJson = vi
      .fn()
      .mockResolvedValueOnce(page([event('other', { start_time: '2026-12-20T17:00:00Z' })]))
      .mockRejectedValueOnce(new Error('HTTP 503'))
    const result = await run(fetchJson)
    expect(update).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    expect(result).toMatchObject(NO_CHANGES)
  })

  it('never touches existing listings when the response is empty', async () => {
    findMany.mockResolvedValue([row('keep')])
    const fetchJson = vi.fn().mockResolvedValue(page([]))
    const result = await run(fetchJson)
    expect(fetchJson).toHaveBeenCalledTimes(1)
    expect(update).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    expect(result).toMatchObject({ imported: 0, ...NO_CHANGES })
  })

  it('does not look up listings beyond a capped fetch', async () => {
    process.env.HELSINKI_EVENTS_PER_RUN = '1'
    try {
      findMany.mockResolvedValue([row('later', { startAt: new Date('2027-01-20T17:00:00Z') })])
      const fetchJson = vi.fn().mockResolvedValue(page([event('first')]))
      await run(fetchJson)
      expect(fetchJson).toHaveBeenCalledTimes(1)
      expect(update).not.toHaveBeenCalled()
    } finally {
      delete process.env.HELSINKI_EVENTS_PER_RUN
    }
  })

  it('fails the run without changing anything when the fetch keeps failing', async () => {
    const fetchJson = vi.fn().mockRejectedValue(new Error('HTTP 500'))
    await expect(run(fetchJson)).rejects.toThrow('HTTP 500')
    expect(create).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
  })

  it('keeps the end of a collapsed run while the first night stays put', async () => {
    findMany.mockResolvedValue([row('run', { endAt: new Date('2026-12-07T19:00:00Z') })])
    const fetchJson = vi.fn().mockResolvedValue(page([event('run')]))
    const result = await run(fetchJson)
    expect(update).not.toHaveBeenCalled()
    expect(result).toMatchObject(NO_CHANGES)
  })
})

const FIXTURE = JSON.parse(
  readFileSync(
    new URL('./__fixtures__/linked-events-music-2026-12-02.json', import.meta.url),
    'utf8',
  ),
) as Record<'helsinki' | 'espoo' | 'vantaa', { data: LinkedEvent[]; meta: { next: null } }>
const FIXTURE_NOW = new Date('2026-12-02T12:00:00Z')

/** Serves the recorded page of whichever municipality the URL asks for. */
const FIXTURE_SOURCES = linkedEventsSources({ LINKED_EVENTS_ESPOO_API: 'off' })

function fixtureFetch(url: string): Promise<unknown> {
  const division = new URL(url).searchParams.get('division') as keyof typeof FIXTURE
  return Promise.resolve(FIXTURE[division])
}

function candidatesFrom(division: keyof typeof FIXTURE): Candidate[] {
  const [source] = linkedEventsSources({ LINKED_EVENTS_DIVISIONS: division })
  return FIXTURE[division].data.flatMap((upstream) => {
    const fields = toImportedEvent(upstream, source!)
    if (!fields) return []
    return [
      {
        id: upstream.id,
        source: source!,
        fields,
        hasLink: Boolean(upstream.info_url?.fi || fields.ticketUrl),
      },
    ]
  })
}

describe('ranking and multi-night runs (recorded 2026-12-02)', () => {
  it('folds consecutive and same-night shows into the first night', () => {
    const runs = collapseMultiNightRuns(candidatesFrom('helsinki'), [])
    expect(runs.collapsed).toBe(2)
    const kept = new Map(runs.kept.map((candidate) => [candidate.id, candidate.fields]))
    // "Saiturin joulu" at Konepajan näyttämö on 2 and 3 December.
    expect(kept.has('helsinki:agqrbchhtm')).toBe(false)
    expect(kept.get('helsinki:agqrbchf24')).toMatchObject({
      startAt: new Date('2026-12-02T16:00:00Z'),
      endAt: new Date('2026-12-03T17:40:00Z'),
    })
    // Two Jazz at Lincoln Center listings for the same night at Finlandia-talo.
    expect(kept.has('helsinki:agpudhkemy')).toBe(false)
    expect(kept.get('helsinki:agpudgy7vy')?.endAt).toEqual(new Date('2026-12-03T20:00:00Z'))
    // Different titles at the same venue stay apart.
    expect(kept.has('helsinki:agrbzmp2yy') && kept.has('helsinki:agrbz3afki')).toBe(true)
  })

  it('keeps a weekly session as separate listings', () => {
    const runs = collapseMultiNightRuns(candidatesFrom('vantaa'), [])
    expect(runs.collapsed).toBe(0)
  })

  it('continues a run imported on an earlier day instead of listing its next night', () => {
    const [second] = candidatesFrom('helsinki').filter(
      (candidate) => candidate.id === 'helsinki:agqrbchhtm',
    )
    const runs = collapseMultiNightRuns(
      [second!],
      [
        {
          id: 'row-first-night',
          title: 'Saiturin joulu',
          place: 'Konepajan näyttämö',
          startAt: new Date('2026-12-02T16:00:00Z'),
          endAt: new Date('2026-12-02T17:40:00Z'),
        },
      ],
    )
    expect(runs.kept).toEqual([])
    expect(runs.extendedRows).toEqual(
      new Map([['row-first-night', new Date('2026-12-03T17:40:00Z')]]),
    )
  })

  it('ranks image, then a ticket or info page, then venue spread, then start time', () => {
    const ranked = rankCandidates(collapseMultiNightRuns(candidatesFrom('helsinki'), []).kept)
    expect(ranked.map((candidate) => candidate.id)).toEqual([
      // Image and link, first event at each venue, by start.
      'helsinki:agrbzmp2yy',
      'helsinki:agqrbchf24',
      'helsinki:agp77cmov4',
      'helsinki:agpudgy7vy',
      'helsinki:agq7tvgoqq',
      // Second event at Soiva.
      'helsinki:agrbz3afki',
      // Image, no link.
      'helsinki:agrbfgyjiu',
      'helsinki:agqygkhkae',
      'helsinki:agq2y3rxrm',
      'helsinki:agqsbb37wy',
    ])
  })
})

describe('importing several sources (recorded 2026-12-02)', () => {
  const findUnique = vi.fn()
  const findMany = vi.fn()
  const create = vi.fn()
  const update = vi.fn()
  const prisma = {
    user: { findUnique },
    venue: { findMany: vi.fn().mockResolvedValue([]) },
    artistEvent: { findMany, create, update, updateMany: vi.fn(), delete: vi.fn() },
  } as never
  const createdIds = () => create.mock.calls.map((call) => call[0].data.externalId as string)

  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    findUnique.mockResolvedValue({ id: 'tahti-user' })
    findMany.mockResolvedValue([])
  })

  it('imports every source in one run, tagged with its source', async () => {
    const fetchJson = vi.fn(fixtureFetch)
    const result = await processImportHelsinkiMusicEventsJob(
      prisma,
      FIXTURE_NOW,
      fetchJson,
      FIXTURE_SOURCES,
    )
    expect(fetchJson.mock.calls.map(([url]) => new URL(url).searchParams.get('division'))).toEqual([
      'helsinki',
      'espoo',
      'vantaa',
    ])
    expect(result.sources).toEqual({
      'linkedevents-helsinki': { fetched: 14, imported: 10 },
      'linkedevents-espoo': { fetched: 4, imported: 2 },
      'linkedevents-vantaa': { fetched: 5, imported: 2 },
    })
    expect(result).toMatchObject({ imported: 14, collapsed: 2, overCap: 0 })
    const espoo = create.mock.calls.find(
      (call) => call[0].data.externalId === 'espoo_le:agqzcefcki',
    )![0].data
    expect(espoo).toMatchObject({
      externalSource: 'linkedevents-espoo',
      location: 'Espoo',
      status: 'DRAFT',
    })
  })

  it('applies the per-run cap across all sources, best-ranked first', async () => {
    process.env.HELSINKI_EVENTS_PER_RUN = '6'
    try {
      const result = await processImportHelsinkiMusicEventsJob(
        prisma,
        FIXTURE_NOW,
        fixtureFetch,
        FIXTURE_SOURCES,
      )
      expect(result.imported).toBe(6)
      expect(result.overCap).toBeGreaterThan(0)
      expect(createdIds()).toEqual([
        'helsinki:agrbzmp2yy',
        'helsinki:agqrbchf24',
        'helsinki:agp77cmov4',
        'helsinki:agpudgy7vy',
        // J.S. Bach in Vantaa, same start as the Finlandia-talo show.
        'helsinki:agq4tlaniy',
        'helsinki:agq7tvgoqq',
      ])
    } finally {
      delete process.env.HELSINKI_EVENTS_PER_RUN
    }
  })

  it('does not import an event again that an earlier run tagged with another source', async () => {
    findMany.mockResolvedValue([
      {
        id: 'row-hype',
        externalSource: HELSINKI_EVENTS_SOURCE,
        externalId: 'helsinki:agqoojfdm4',
        status: 'DRAFT',
        title: 'Hype Live pikkujoulut',
        startAt: new Date('2026-12-05T15:30:00Z'),
        endAt: new Date('2026-12-05T21:00:00Z'),
        place: 'Hybridiarena Hype',
        location: 'Espoo',
      },
    ])
    const result = await processImportHelsinkiMusicEventsJob(
      prisma,
      FIXTURE_NOW,
      fixtureFetch,
      FIXTURE_SOURCES,
    )
    expect(createdIds()).not.toContain('helsinki:agqoojfdm4')
    expect(result.sources['linkedevents-espoo']).toEqual({ fetched: 4, imported: 1 })
  })
})

describe('fetchJsonWithRetry', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })
  const noWait = vi.fn().mockResolvedValue(undefined)

  it('retries a transient failure with a growing delay', async () => {
    fetchText
      .mockRejectedValueOnce(new Error('HTTP 503'))
      .mockRejectedValueOnce(new Error('HTTP 502'))
      .mockResolvedValueOnce('{"ok":true}')
    await expect(fetchJsonWithRetry('https://x', noWait)).resolves.toEqual({ ok: true })
    expect(noWait.mock.calls.map((call) => call[0])).toEqual([1500, 4500])
  })

  it('gives up after three attempts', async () => {
    fetchText.mockRejectedValue(new Error('HTTP 500'))
    await expect(fetchJsonWithRetry('https://x', noWait)).rejects.toThrow('HTTP 500')
    expect(fetchText).toHaveBeenCalledTimes(3)
  })

  it('does not retry a missing event', async () => {
    fetchText.mockRejectedValue(new Error('HTTP 404'))
    await expect(fetchJsonWithRetry('https://x', noWait)).rejects.toThrow('HTTP 404')
    expect(fetchText).toHaveBeenCalledTimes(1)
  })
})

describe('more events, live straight away (2026-12-04)', () => {
  const findUnique = vi.fn()
  const findMany = vi.fn()
  const create = vi.fn()
  const update = vi.fn()
  const updateMany = vi.fn()
  const venues = vi.fn()
  const prisma = {
    user: { findUnique },
    venue: { findMany: venues },
    artistEvent: { findMany, create, update, updateMany, delete: vi.fn() },
  } as never
  const ESPOO_ONLY = linkedEventsSources({ LINKED_EVENTS_DIVISIONS: 'none' }).filter(
    (source) => source.tag === ESPOO_EVENTS_SOURCE,
  )
  const page = (data: LinkedEvent[]) => ({ data, meta: { next: null } })

  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.EVENTS_IMPORT_PUBLISH
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    findUnique.mockResolvedValue({ id: 'tahti-user' })
    findMany.mockResolvedValue([])
    updateMany.mockResolvedValue({ count: 0 })
    venues.mockResolvedValue([])
  })

  it('publishes imported events', async () => {
    const fetchJson = vi.fn().mockResolvedValue(page([event('new')]))
    const result = await processImportHelsinkiMusicEventsJob(prisma, NOW, fetchJson, HELSINKI_ONLY)
    expect(result.imported).toBe(1)
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: 'PUBLISHED', publishedAt: NOW, externalId: 'new' }),
    })
  })

  it('publishes upcoming drafts left by earlier runs, not past or cancelled ones', async () => {
    findMany.mockResolvedValue([
      row('waiting', { status: 'DRAFT' }),
      row('over', { status: 'DRAFT', startAt: new Date('2026-11-24T10:00:00Z') }),
      row('live'),
    ])
    updateMany.mockResolvedValue({ count: 1 })
    const fetchJson = vi
      .fn()
      .mockResolvedValue(page([event('waiting'), event('over'), event('live')]))
    const result = await processImportHelsinkiMusicEventsJob(prisma, NOW, fetchJson, HELSINKI_ONLY)
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['row-waiting'] }, status: 'DRAFT', publishedAt: null },
      data: { status: 'PUBLISHED', publishedAt: NOW },
    })
    expect(result.published).toBe(1)
  })

  it('never republishes a listing the board hid', async () => {
    findMany.mockResolvedValue([
      row('hidden', { status: 'DRAFT', publishedAt: new Date('2026-11-20T10:00:00Z') }),
    ])
    const fetchJson = vi.fn().mockResolvedValue(page([event('hidden')]))
    const result = await processImportHelsinkiMusicEventsJob(prisma, NOW, fetchJson, HELSINKI_ONLY)
    expect(updateMany).not.toHaveBeenCalled()
    expect(result.published).toBe(0)
  })

  it("links a listing to the venue in Tahti's directory with the same name and town", async () => {
    venues.mockResolvedValue([
      { id: 'venue-tavastia', name: 'Tavastia', city: 'Helsinki' },
      { id: 'venue-sello', name: 'Sellosali', city: 'Espoo' },
      { id: 'venue-tavastia-tampere', name: 'Tavastia', city: 'Tampere' },
    ])
    const fetchJson = vi.fn().mockResolvedValue(
      page([
        event('a', {
          location: { name: { fi: 'TAVASTIA' }, address_locality: { fi: 'Helsinki' } },
        }),
        event('b', {
          location: { name: { fi: 'Sellosali' }, address_locality: { fi: 'Helsinki' } },
        }),
        event('c', {
          location: { name: { fi: 'Musiikkitalo' }, address_locality: { fi: 'Helsinki' } },
        }),
      ]),
    )
    const result = await processImportHelsinkiMusicEventsJob(prisma, NOW, fetchJson, HELSINKI_ONLY)
    const venueOf = (id: string) =>
      create.mock.calls.find((call) => call[0].data.externalId === id)![0].data.venueId
    expect(venueOf('a')).toBe('venue-tavastia')
    expect(venueOf('b')).toBeNull()
    expect(venueOf('c')).toBeNull()
    expect(result.linkedToVenue).toBe(1)
    expect(venues).toHaveBeenCalledWith({
      where: { verifiedAt: { not: null } },
      select: { id: true, name: true, city: true },
    })
  })

  it('keeps imports as drafts when EVENTS_IMPORT_PUBLISH is off', async () => {
    process.env.EVENTS_IMPORT_PUBLISH = 'off'
    findMany.mockResolvedValue([row('waiting', { status: 'DRAFT' })])
    const fetchJson = vi.fn().mockResolvedValue(page([event('new'), event('waiting')]))
    const result = await processImportHelsinkiMusicEventsJob(prisma, NOW, fetchJson, HELSINKI_ONLY)
    expect(updateMany).not.toHaveBeenCalled()
    expect(result.published).toBe(0)
    expect(create.mock.calls[0]![0].data).toMatchObject({ status: 'DRAFT', publishedAt: null })
  })

  it("reads Espoo's own API without a division and links to Espoo's event page", async () => {
    const fetchJson = vi.fn().mockResolvedValue(
      page([
        event('espooevents:abc', {
          info_url: null,
          offers: null,
          location: { name: { fi: 'Sellosali' }, address_locality: { fi: 'Espoon kaupunki' } },
        }),
      ]),
    )
    await processImportHelsinkiMusicEventsJob(prisma, NOW, fetchJson, ESPOO_ONLY)
    const url = new URL(fetchJson.mock.calls[0]![0] as string)
    expect(`${url.origin}${url.pathname}`).toBe(ESPOO_API_URL)
    expect(url.searchParams.has('division')).toBe(false)
    expect(create.mock.calls[0]![0].data).toMatchObject({
      externalSource: ESPOO_EVENTS_SOURCE,
      location: 'Espoo',
      eventUrl: 'https://www.espoo.fi/fi/tapahtumat/espooevents%3Aabc',
      description: expect.stringContaining('Espoon kaupungin tapahtumarajapinta'),
    })
  })

  it("does not list Espoo's copy of a show Helsinki's API already gave", async () => {
    const sources = linkedEventsSources({ LINKED_EVENTS_DIVISIONS: 'espoo' })
    const fetchJson = vi.fn((url: string) =>
      Promise.resolve(
        url.startsWith(ESPOO_API_URL)
          ? page([
              event('espooevents:x', {
                name: { fi: 'Tapiola Sinfonietta: Joulukonsertti!' },
                location: { name: { fi: 'Tapiola-sali' } },
              }),
            ])
          : page([
              event('espoo_le:y', {
                name: { fi: 'Tapiola Sinfonietta – joulukonsertti' },
                location: { name: { fi: 'Tapiola-Sali' } },
              }),
            ]),
      ),
    )
    const result = await processImportHelsinkiMusicEventsJob(prisma, NOW, fetchJson, sources)
    expect(result.imported).toBe(1)
    expect(result.collapsed).toBe(1)
    expect(create.mock.calls[0]![0].data.externalId).toBe('espoo_le:y')
  })
})

describe('isNotAShow', () => {
  const keyword = (id: string) => ({ '@id': `https://api.hel.fi/linkedevents/v1/keyword/${id}/` })

  it('drops exhibitions, courses and workshops tagged with music', () => {
    expect(isNotAShow(event('a', { keywords: [keyword('yso:p1808'), keyword('yso:p5121')] }))).toBe(
      true,
    )
    expect(isNotAShow(event('b', { keywords: [keyword('yso:p9270')] }))).toBe(true)
    expect(isNotAShow(event('c', { keywords: [keyword('kulke:732')] }))).toBe(true)
  })

  it('drops anything running three days or more', () => {
    expect(
      isNotAShow(
        event('d', { start_time: '2026-12-01T10:00:00Z', end_time: '2026-12-04T10:00:00Z' }),
      ),
    ).toBe(true)
  })

  it('keeps a concert, a late show and a two-night festival day', () => {
    expect(isNotAShow(event('e', { keywords: [keyword('yso:p11185')] }))).toBe(false)
    expect(
      isNotAShow(
        event('f', { start_time: '2026-12-05T20:00:00Z', end_time: '2026-12-06T02:00:00Z' }),
      ),
    ).toBe(false)
    expect(toImportedEvent(event('g', { keywords: [keyword('yso:p5121')] }))).toBeNull()
  })
})

describe('baby, children and community programme (2026-12-07)', () => {
  const keyword = (id: string) => ({ '@id': `https://api.hel.fi/linkedevents/v1/keyword/${id}/` })

  it('skips family keywords, playparks, care homes and sing-alongs', () => {
    const family = event('k1', { keywords: [keyword('yso:p1808'), keyword('yso:p13050')] })
    expect(toImportedEvent(family)).toBeNull()
    const playpark = event('k2', {
      name: { fi: 'Musiikkituokio' },
      location: { name: { fi: 'Leikkipuisto Brahe' }, address_locality: { fi: 'Helsinki' } },
    })
    expect(toImportedEvent(playpark)).toBeNull()
    const babies = event('k3', { name: { fi: 'Vauvamuskari' } })
    expect(toImportedEvent(babies)).toBeNull()
    const careHome = event('k4', {
      location: {
        name: { fi: 'Kampin palvelukeskus' },
        address_locality: { fi: 'Helsinki' },
      },
    })
    expect(toImportedEvent(careHome)).toBeNull()
    expect(toImportedEvent(event('k5', { name: { fi: 'Avoin karaokeryhmä' } }))).toBeNull()
  })

  it('keeps real gigs, choirs and church concerts', () => {
    for (const [title, place] of [
      ['Käärijä', 'Tavastia-klubi'],
      ['HKO: Pieni alkusoitto', 'Musiikkitalo'],
      ['Kilven Kuoro: Valoa! -joulukonsertti', 'Uspenskin katedraali'],
      ['Rajaton Joulu 2026', 'Finlandia-talo'],
    ] as const) {
      const kept = toImportedEvent(
        event('keep', {
          name: { fi: title },
          location: { name: { fi: place }, address_locality: { fi: 'Helsinki' } },
        }),
      )
      expect(kept?.title).toBe(title)
    }
  })

  describe('clearing listings imported earlier', () => {
    const findUnique = vi.fn()
    const findMany = vi.fn()
    const deleteMany = vi.fn()
    const prisma = {
      user: { findUnique },
      venue: { findMany: vi.fn().mockResolvedValue([]) },
      artistEvent: {
        findMany,
        create: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
        delete: vi.fn(),
        deleteMany,
      },
    } as never

    beforeEach(() => {
      vi.clearAllMocks()
      vi.spyOn(console, 'log').mockImplementation(() => undefined)
      findUnique.mockResolvedValue({ id: 'tahti-user' })
    })

    it('deletes upcoming baby and care-home listings that have no comments', async () => {
      const baby = row('baby', { title: 'Vauva-aamu', place: 'Leikkipuisto Strömberg' })
      const concert = row('concert')
      findMany.mockResolvedValueOnce([baby, concert]).mockResolvedValueOnce([{ id: 'row-baby' }])
      deleteMany.mockResolvedValue({ count: 1 })
      const fetchJson = vi
        .fn()
        .mockResolvedValue({ data: [event('concert')], meta: { next: null } })
      const result = await processImportHelsinkiMusicEventsJob(
        prisma,
        NOW,
        fetchJson,
        HELSINKI_ONLY,
      )
      expect(findMany.mock.calls[1]![0].where).toMatchObject({
        id: { in: ['row-baby'] },
        comments: { none: {} },
      })
      expect(deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['row-baby'] } } })
      expect(result.clutterRemoved).toBe(1)
    })

    it('deletes a listing whose upstream copy is now tagged for families', async () => {
      const kidsUpstream = event('late-tag', {
        keywords: [keyword('yso:p1808'), keyword('yso:p4354')],
      })
      findMany.mockResolvedValueOnce([row('late-tag')])
      deleteMany.mockResolvedValue({ count: 1 })
      const fetchJson = vi.fn().mockResolvedValue({ data: [kidsUpstream], meta: { next: null } })
      const result = await processImportHelsinkiMusicEventsJob(
        prisma,
        NOW,
        fetchJson,
        HELSINKI_ONLY,
      )
      expect(deleteMany).toHaveBeenCalledWith({
        where: { id: 'row-late-tag', comments: { none: {} } },
      })
      expect(result.clutterRemoved).toBe(1)
    })
  })

  describe('linkedEventPrice', () => {
    it('returns free when an offer is marked is_free', () => {
      expect(linkedEventPrice([{ is_free: true, price: null }])).toEqual({
        priceText: null,
        isFree: true,
      })
    })

    it('returns the offer price text when paid', () => {
      expect(linkedEventPrice([{ is_free: false, price: { fi: '10/5€', en: '10/5€' } }])).toEqual({
        priceText: '10/5€',
        isFree: false,
      })
    })

    it('treats free-entry price labels and zero euro as free', () => {
      expect(linkedEventPrice([{ price: { fi: 'Vapaa pääsy' } }])).toEqual({
        priceText: null,
        isFree: true,
      })
      expect(linkedEventPrice([{ price: { fi: '0 €' } }])).toEqual({
        priceText: null,
        isFree: true,
      })
    })

    it('returns nulls when offers carry no price or free flag', () => {
      expect(linkedEventPrice([{ info_url: { fi: 'https://tickets.example' } }])).toEqual({
        priceText: null,
        isFree: null,
      })
      expect(linkedEventPrice([])).toEqual({ priceText: null, isFree: null })
    })
  })
})
