// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { importClutterReason, MIN_AUDIENCE_AGE } from '../lib/event-import-filter.js'
import type { ExternalEvent, FetchText } from '../lib/external-event-upsert.js'
import { plainExcerpt } from '../lib/music-feeds.js'

export const BILETTI_SOURCE = 'biletti'
const BILETTI_BASE = 'https://biletti.fi'
const BILETTI_ASSETS = 'https://assets.biletti.fi'
/** Music categories only; stand-up, theatre, film and burlesque are left out. */
export const BILETTI_CATEGORY_PATHS = ['/tulevat/live', '/tulevat/klubi', '/tulevat/festivaali']

export type TicketStatus = 'ON_SALE' | 'SOLD_OUT' | 'NOT_YET'

interface BilettiPayloadEvent {
  id?: number
  uuid?: string
  slug?: string
  name?: { fi?: string | null; en?: string | null } | string | null
  info?: { fi?: string | null; en?: string | null } | null
  info_short?: string | null
  venue_name?: string | null
  venue_address?: string | null
  venue_city?: string | null
  venue_zip?: string | null
  banner_filename?: string | null
  start_time?: string | null
  end_time?: string | null
  age_limit?: number | null
  soldOut?: boolean | null
  freeEvent?: boolean | null
  tickets_starting?: string | number | null
  sale_starts?: string | null
  ticketSaleIsStarting?: { upcoming?: boolean | null; saleStarts?: string | null } | null
}

export type BilettiEvent = ExternalEvent & { address: string }

const WRAPPERS = new Set(['Reactive', 'ShallowReactive', 'Ref', 'ShallowRef', 'EmptyRef'])

/** Reads the page data Nuxt embeds in a biletti.fi page (a flat array where
 * objects point at other entries by index) and returns every event object
 * in it, resolved. */
export function bilettiPayloadEvents(html: string): BilettiPayloadEvent[] {
  const raw = /<script[^>]*id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1]
  if (!raw) return []
  const table = JSON.parse(raw) as unknown[]
  const resolve = (index: unknown, depth: number): unknown => {
    if (typeof index !== 'number' || depth > 8) return null
    const value = table[index]
    if (Array.isArray(value)) {
      if (typeof value[0] === 'string' && WRAPPERS.has(value[0]))
        return resolve(value[1], depth + 1)
      return value.map((item) => resolve(item, depth + 1))
    }
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, resolve(item, depth + 1)]),
      )
    }
    return value
  }
  const seen = new Set<string>()
  const events: BilettiPayloadEvent[] = []
  table.forEach((value, index) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return
    if (!('slug' in value) || !('start_time' in value)) return
    const event = resolve(index, 0) as BilettiPayloadEvent
    if (!event.slug || seen.has(event.slug)) return
    seen.add(event.slug)
    events.push(event)
  })
  return events
}

function localized(value: BilettiPayloadEvent['name']): string {
  if (!value) return ''
  if (typeof value === 'string') return value
  return value.fi || value.en || ''
}

function validDate(value: string | null | undefined): Date | null {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/** On sale, sold out, or not on sale yet (with when it starts). Null for a
 * free event. */
export function bilettiTicketStatus(event: BilettiPayloadEvent): {
  ticketStatus: TicketStatus | null
  ticketSaleStartsAt: Date | null
} {
  if (event.freeEvent) return { ticketStatus: null, ticketSaleStartsAt: null }
  if (event.soldOut) return { ticketStatus: 'SOLD_OUT', ticketSaleStartsAt: null }
  if (event.ticketSaleIsStarting?.upcoming) {
    return {
      ticketStatus: 'NOT_YET',
      ticketSaleStartsAt: validDate(event.ticketSaleIsStarting.saleStarts ?? event.sale_starts),
    }
  }
  return { ticketStatus: 'ON_SALE', ticketSaleStartsAt: null }
}

/** Price from biletti.fi's `freeEvent` and `tickets_starting` fields. */
export function bilettiEventPrice(event: BilettiPayloadEvent): {
  isFree: boolean | null
  priceText: string | null
} {
  if (event.freeEvent) return { isFree: true, priceText: null }
  const raw =
    typeof event.tickets_starting === 'number'
      ? event.tickets_starting
      : typeof event.tickets_starting === 'string'
        ? Number(event.tickets_starting.trim().replace(',', '.'))
        : Number.NaN
  if (!Number.isFinite(raw) || raw < 0) return { isFree: null, priceText: null }
  if (raw === 0) return { isFree: true, priceText: null }
  const formatted = Number.isInteger(raw) ? String(raw) : raw.toFixed(2)
  return { isFree: false, priceText: `${formatted} €` }
}

/** One biletti.fi event as an outside listing. Fields are null (left out)
 * for an event under 15, without a time or venue, or that the import
 * filter calls clutter. */
export function toBilettiEvent(event: BilettiPayloadEvent): BilettiEvent | null {
  const id = event.uuid || (event.id == null ? '' : String(event.id))
  if (!id || !event.slug) return null
  const title = plainExcerpt(localized(event.name), 200)
  const startAt = validDate(event.start_time)
  const place = plainExcerpt(event.venue_name ?? '', 120)
  const town = plainExcerpt(event.venue_city ?? '', 80)
  const age = event.age_limit ?? 0
  const address = [
    plainExcerpt(event.venue_address ?? '', 120),
    [event.venue_zip, event.venue_city].filter(Boolean).join(' '),
  ]
    .filter(Boolean)
    .join(', ')
  if (!title || !startAt || !place || (age > 0 && age < MIN_AUDIENCE_AGE)) {
    return { id, fields: null, address }
  }
  const url = `${BILETTI_BASE}/e/${event.slug}`
  const description = [
    plainExcerpt(
      localized(event.info).replace(/<\/p>\s*<p>/gi, '\n\n') || event.info_short || '',
      600,
    ),
    'Biletti.fi',
  ]
    .filter(Boolean)
    .join('\n\n')
  if (importClutterReason({ title, description, place }) !== null) {
    return { id, fields: null, address }
  }
  return {
    id,
    address,
    fields: {
      title,
      description,
      place,
      location: town || 'Suomi',
      eventUrl: url,
      ticketUrl: url,
      imageUrl: event.banner_filename ? `${BILETTI_ASSETS}/${event.banner_filename}` : null,
      startAt,
      endAt: validDate(event.end_time),
      ...bilettiTicketStatus(event),
      ...bilettiEventPrice(event),
    },
  }
}

/** Upcoming music events from biletti.fi's own category pages (what a
 * visitor's browser gets on first load), never its API host, whose
 * robots.txt asks automated clients to stay away. */
export async function bilettiEvents(fetchText: FetchText): Promise<BilettiEvent[]> {
  const byId = new Map<string, BilettiEvent>()
  for (const path of BILETTI_CATEGORY_PATHS) {
    for (const event of bilettiPayloadEvents(await fetchText(`${BILETTI_BASE}${path}`))) {
      const listing = toBilettiEvent(event)
      if (listing && !byId.has(listing.id)) byId.set(listing.id, listing)
    }
  }
  return [...byId.values()]
}
