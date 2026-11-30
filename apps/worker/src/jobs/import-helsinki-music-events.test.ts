// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { beforeEach, describe, expect, it, vi } from 'vitest'

const { fetchText } = vi.hoisted(() => ({ fetchText: vi.fn() }))
vi.mock('../lib/music-feeds.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/music-feeds.js')>()),
  fetchText,
}))

import {
  fetchJsonWithRetry,
  HELSINKI_EVENTS_SOURCE,
  processImportHelsinkiMusicEventsJob,
  toImportedEvent,
  type LinkedEvent,
} from './import-helsinki-music-events.js'

const NOW = new Date('2026-11-24T12:00:00Z')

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

describe('toImportedEvent', () => {
  it('maps a scheduled concert with attribution', () => {
    const fields = toImportedEvent(event('e1'))!
    expect(fields).toMatchObject({
      title: 'Konsertti e1',
      place: 'Musiikkitalo',
      location: 'Helsinki',
      eventUrl: 'https://venue.example/e1',
      imageUrl: 'https://img.example/e1.jpg',
    })
    expect(fields.description).toContain('Ilta täynnä musiikkia.')
    expect(fields.description).toContain('CC BY 4.0')
  })

  it.each([
    ['a recurring series parent', { super_event_type: 'recurring' }],
    ['a cancelled event', { event_status: 'EventCancelled' }],
    ['an event without a place', { location: null }],
    ['an event without a start', { start_time: null }],
  ])('skips %s', (_label, patch) => {
    expect(toImportedEvent(event('x', patch as Partial<LinkedEvent>))).toBeNull()
  })
})

const NO_CHANGES = { updated: 0, cancelled: 0, removed: 0 }

function row(externalId: string, patch: Record<string, unknown> = {}) {
  return {
    id: `row-${externalId}`,
    externalId,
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
  const remove = vi.fn()
  const prisma = {
    user: { findUnique },
    artistEvent: { findMany, create, update, delete: remove },
  } as never

  const page = (data: LinkedEvent[], next: string | null = null) => ({ data, meta: { next } })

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

    const result = await processImportHelsinkiMusicEventsJob(prisma, NOW)

    expect(result).toEqual({ imported: 1, skipped: 1, ...NO_CHANGES, hostMissing: false })
    expect(fetchText.mock.calls[0]![0]).toContain('keyword=yso%3Ap1808')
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
    const result = await processImportHelsinkiMusicEventsJob(prisma, NOW)
    expect(result).toEqual({
      imported: 0,
      skipped: 0,
      ...NO_CHANGES,
      hostMissing: true,
    })
    expect(fetchText).not.toHaveBeenCalled()
  })

  it('follows paging to the next page', async () => {
    const next = 'https://api.hel.fi/linkedevents/v1/event/?page=2'
    const fetchJson = vi
      .fn()
      .mockResolvedValueOnce(page([event('a')], next))
      .mockResolvedValueOnce(page([event('b')]))
    const result = await processImportHelsinkiMusicEventsJob(prisma, NOW, fetchJson)
    expect(fetchJson).toHaveBeenCalledTimes(2)
    expect(result.imported).toBe(2)
  })

  it('moves a rescheduled event instead of duplicating it', async () => {
    findMany.mockResolvedValue([row('moved')])
    const fetchJson = vi
      .fn()
      .mockResolvedValue(page([event('moved', { start_time: '2026-12-09T18:00:00Z' })]))
    const result = await processImportHelsinkiMusicEventsJob(prisma, NOW, fetchJson)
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
    const result = await processImportHelsinkiMusicEventsJob(prisma, NOW, fetchJson)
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
    const result = await processImportHelsinkiMusicEventsJob(prisma, NOW, fetchJson)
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
    const result = await processImportHelsinkiMusicEventsJob(prisma, NOW, fetchJson)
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
    const result = await processImportHelsinkiMusicEventsJob(prisma, NOW, fetchJson)
    expect(update).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    expect(result).toMatchObject(NO_CHANGES)
  })

  it('never touches existing listings when the response is empty', async () => {
    findMany.mockResolvedValue([row('keep')])
    const fetchJson = vi.fn().mockResolvedValue(page([]))
    const result = await processImportHelsinkiMusicEventsJob(prisma, NOW, fetchJson)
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
      await processImportHelsinkiMusicEventsJob(prisma, NOW, fetchJson)
      expect(fetchJson).toHaveBeenCalledTimes(1)
      expect(update).not.toHaveBeenCalled()
    } finally {
      delete process.env.HELSINKI_EVENTS_PER_RUN
    }
  })

  it('fails the run without changing anything when the fetch keeps failing', async () => {
    const fetchJson = vi.fn().mockRejectedValue(new Error('HTTP 500'))
    await expect(processImportHelsinkiMusicEventsJob(prisma, NOW, fetchJson)).rejects.toThrow(
      'HTTP 500',
    )
    expect(create).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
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
