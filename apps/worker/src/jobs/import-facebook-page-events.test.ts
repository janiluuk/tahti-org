// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it, vi } from 'vitest'
import {
  facebookPageSources,
  processImportFacebookPageEventsJob,
  toFacebookEvent,
  type FacebookGraphEvent,
} from './import-facebook-page-events.js'

const NOW = new Date('2026-12-07T12:00:00Z')
const SOURCE = { pageId: 'kaikuhelsinki', label: 'Kaiku' }

const gig = (patch: Partial<FacebookGraphEvent> = {}): FacebookGraphEvent => ({
  id: '111222333444',
  name: 'Techno Friday',
  description: '<p>All night long</p>',
  start_time: '2026-12-11T22:00:00+0200',
  end_time: '2026-12-12T04:00:00+0200',
  ticket_uri: 'https://tickets.example/tf',
  cover: { source: 'https://scontent.xx.fbcdn.net/cover.jpg?oe=1' },
  place: { name: 'Kaiku', location: { city: 'Helsinki' } },
  ...patch,
})

function fakePrisma(
  known: Array<{ id: string; externalId: string; status: string }> = [],
  upcoming: Array<{ title: string; startAt: Date }> = [],
) {
  return {
    user: { findUnique: vi.fn().mockResolvedValue({ id: 'host' }) },
    artistEvent: {
      findMany: vi
        .fn()
        .mockImplementation(({ where }: { where: { externalSource?: string } }) =>
          Promise.resolve(where.externalSource ? known : upcoming),
        ),
      create: vi.fn().mockResolvedValue({}),
      update: vi.fn().mockResolvedValue({}),
    },
  }
}

describe('Facebook page events import', () => {
  it('reads pages only when a token and page list are set', () => {
    expect(facebookPageSources({ FACEBOOK_EVENT_PAGES: 'kaiku' })).toEqual([])
    expect(
      facebookPageSources({
        FACEBOOK_GRAPH_TOKEN: 't',
        FACEBOOK_EVENT_PAGES: 'kaikuhelsinki:Kaiku, 12345 ,bad page',
      }),
    ).toEqual([
      { pageId: 'kaikuhelsinki', label: 'Kaiku', token: 't' },
      { pageId: '12345', label: '12345', token: 't' },
    ])
  })

  it('gives each Page its own token and drops Pages without one', () => {
    expect(
      facebookPageSources({
        FACEBOOK_EVENT_PAGES: 'kaiku:Kaiku,tavastia:Tavastia,other',
        FACEBOOK_PAGE_TOKENS: 'kaiku=tok-k, tavastia=tok-t',
      }),
    ).toEqual([
      { pageId: 'kaiku', label: 'Kaiku', token: 'tok-k' },
      { pageId: 'tavastia', label: 'Tavastia', token: 'tok-t' },
    ])
  })

  it('maps title, place, times, image, tickets and the Facebook link', () => {
    const fields = toFacebookEvent(gig(), SOURCE)!
    expect(fields).toMatchObject({
      title: 'Techno Friday',
      place: 'Kaiku',
      location: 'Helsinki',
      eventUrl: 'https://www.facebook.com/events/111222333444/',
      ticketUrl: 'https://tickets.example/tf',
      imageUrl: 'https://scontent.xx.fbcdn.net/cover.jpg?oe=1',
    })
    expect(fields.description).toBe('All night long\n\nFacebook: Kaiku')
    expect(toFacebookEvent(gig({ place: undefined }), SOURCE)).toBeNull()
  })

  it('imports new events, refreshes known ones, cancels and skips duplicates', async () => {
    const prisma = fakePrisma(
      [
        { id: 'row-known', externalId: 'known', status: 'PUBLISHED' },
        { id: 'row-gone', externalId: 'gone', status: 'PUBLISHED' },
      ],
      [{ title: 'techno  friday', startAt: new Date('2026-12-11T20:00:00Z') }],
    )
    const fetchJson = vi.fn().mockResolvedValue({
      data: [
        gig(),
        gig({ id: 'fresh', name: 'Minimal Saturday', start_time: '2026-12-12T22:00:00+0200' }),
        gig({
          id: 'known',
          name: 'Renamed night',
          cover: { source: 'https://new.fbcdn.net/c.jpg' },
        }),
        gig({ id: 'gone', is_canceled: true }),
        gig({ id: 'past', name: 'Old', start_time: '2026-11-01T22:00:00+0200' }),
      ],
    })
    const result = await processImportFacebookPageEventsJob(
      prisma as never,
      NOW,
      fetchJson,
      [SOURCE],
      'token',
    )
    expect(fetchJson.mock.calls[0]![0]).toContain('/kaikuhelsinki/events?time_filter=upcoming')
    expect(result).toMatchObject({ imported: 1, updated: 1, cancelled: 1, skipped: 2 })
    expect(prisma.artistEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        title: 'Minimal Saturday',
        externalSource: 'facebook',
        externalId: 'fresh',
        status: 'PUBLISHED',
      }),
    })
    expect(prisma.artistEvent.update).toHaveBeenCalledWith({
      where: { id: 'row-known' },
      data: expect.objectContaining({
        title: 'Renamed night',
        imageUrl: 'https://new.fbcdn.net/c.jpg',
      }),
    })
    expect(prisma.artistEvent.update).toHaveBeenCalledWith({
      where: { id: 'row-gone' },
      data: { status: 'CANCELLED' },
    })
  })

  it('does nothing when unconfigured and records pages that fail', async () => {
    const prisma = fakePrisma()
    expect(
      (await processImportFacebookPageEventsJob(prisma as never, NOW, vi.fn(), [])).configured,
    ).toBe(false)
    const failed = await processImportFacebookPageEventsJob(
      prisma as never,
      NOW,
      vi.fn().mockRejectedValue(new Error('HTTP 400')),
      [SOURCE],
      'token',
    )
    expect(failed.failedPages).toEqual(['kaikuhelsinki'])
  })
})
