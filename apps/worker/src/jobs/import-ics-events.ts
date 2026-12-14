// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { createHash } from 'node:crypto'
import type { PrismaClient } from '@tahti/db'
import { helsinkiWallClockToIso } from '@tahti/shared'
import { importClutterReason } from '../lib/event-import-filter.js'
import {
  defaultFetchText,
  tahtiHostId,
  upsertExternalEvents,
  type ExternalEvent,
  type ExternalEventFields,
  type ExternalUpsertResult,
  type FetchText,
} from '../lib/external-event-upsert.js'
import { plainExcerpt } from '../lib/music-feeds.js'

const DAYS_AHEAD = 120
const EVENTS_PER_FEED = 200

/** Calendar feeds to import, from `EVENTS_ICS_FEEDS`: https URLs separated by
 * commas, spaces or new lines. */
export function icsFeedUrls(value = process.env.EVENTS_ICS_FEEDS ?? ''): string[] {
  const urls: string[] = []
  for (const entry of value.split(/[\s,]+/)) {
    const url = entry.trim().replace(/^webcal:\/\//i, 'https://')
    if (!url) continue
    try {
      if (new URL(url).protocol === 'https:' && !urls.includes(url)) urls.push(url)
    } catch {
      continue
    }
  }
  return urls
}

/** One source per feed, so a feed that drops an event only cancels its own. */
export function icsSource(feedUrl: string): string {
  const host = new URL(feedUrl).hostname.replace(/^www\./, '')
  return `ics:${host}:${createHash('sha256').update(feedUrl).digest('hex').slice(0, 8)}`
}

interface IcsProperty {
  params: Record<string, string>
  value: string
}

type IcsEvent = Record<string, IcsProperty>

function unfold(body: string): string[] {
  return body
    .replace(/\r\n?/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n')
}

function unescapeText(value: string): string {
  return value.replace(/\\([nN,;\\])/g, (_match, char: string) =>
    char === 'n' || char === 'N' ? '\n' : char,
  )
}

/** The VEVENT blocks of an iCalendar body, each property by name. */
export function parseIcsEvents(body: string): IcsEvent[] {
  const events: IcsEvent[] = []
  let current: IcsEvent | null = null
  let depth = 0
  for (const line of unfold(body)) {
    if (/^BEGIN:VEVENT$/i.test(line)) {
      current = {}
      depth = 0
      continue
    }
    if (!current) continue
    if (/^BEGIN:/i.test(line)) depth++
    else if (/^END:VEVENT$/i.test(line)) {
      events.push(current)
      current = null
    } else if (/^END:/i.test(line)) depth--
    else if (depth === 0) {
      const colon = line.indexOf(':')
      if (colon <= 0) continue
      const [name, ...params] = line.slice(0, colon).split(';')
      const key = name!.toUpperCase()
      if (current[key]) continue
      current[key] = {
        params: Object.fromEntries(
          params.map((param) => {
            const [k, v = ''] = param.split('=')
            return [k!.toUpperCase(), v.replace(/^"|"$/g, '')]
          }),
        ),
        value: line.slice(colon + 1),
      }
    }
  }
  return events
}

/** DTSTART/DTEND as an instant: UTC when it ends in Z, otherwise read on a
 * Helsinki wall clock (the feeds are Finnish). An all-day date starts at 00:00. */
export function icsDate(property: IcsProperty | undefined): { at: Date; allDay: boolean } | null {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(
    property?.value.trim() ?? '',
  )
  if (!match) return null
  const [, y, mo, d, h, mi, s, z] = match
  if (h === undefined) {
    const iso = helsinkiWallClockToIso(`${y}-${mo}-${d} 00:00`)
    return iso ? { at: new Date(iso), allDay: true } : null
  }
  if (z) return { at: new Date(Date.UTC(+y!, +mo! - 1, +d!, +h, +mi!, +(s ?? 0))), allDay: false }
  const iso = helsinkiWallClockToIso(`${y}-${mo}-${d} ${h}:${mi}:${s ?? '00'}`)
  return iso ? { at: new Date(iso), allDay: false } : null
}

function textOf(event: IcsEvent, key: string, max = 200): string {
  const raw = event[key]?.value
  return raw ? plainExcerpt(unescapeText(raw), max).trim() : ''
}

function httpsUrl(value: string): string | null {
  try {
    const url = new URL(value.trim())
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null
  } catch {
    return null
  }
}

/** "Tavastia, Urho Kekkosen katu 4-6, 00100 Helsinki": the venue first, the
 * city last without its postcode. */
export function splitIcsLocation(location: string): { place: string; city: string } {
  const parts = location
    .split(/\s*[,\n]\s*/)
    .map((part) => part.trim())
    .filter(Boolean)
  const place = parts[0] ?? ''
  const last = parts.length > 1 ? parts[parts.length - 1]! : ''
  const city = last
    .replace(/^\d{5}\s*/, '')
    .replace(/,?\s*(Finland|Suomi)$/i, '')
    .trim()
  return { place, city: /\d/.test(city) ? '' : city }
}

/** Tahti listing fields for one calendar event, or null without a title,
 * start, venue or page link, or when it is not a show for listeners. */
export function toIcsEvent(event: IcsEvent): ExternalEvent | null {
  const uid = event.UID?.value.trim()
  if (!uid) return null
  if (event.STATUS?.value.trim().toUpperCase() === 'CANCELLED') {
    return { id: uid, cancelled: true, fields: null }
  }
  const start = icsDate(event.DTSTART)
  const title = textOf(event, 'SUMMARY')
  const { place, city } = splitIcsLocation(unescapeText(event.LOCATION?.value ?? ''))
  const eventUrl = httpsUrl(unescapeText(event.URL?.value ?? ''))
  if (!start || !title || !place || !eventUrl) return { id: uid, fields: null }
  const end = icsDate(event.DTEND)
  const fields: ExternalEventFields = {
    title,
    description: textOf(event, 'DESCRIPTION', 2000),
    place,
    location: city,
    eventUrl,
    ticketUrl: null,
    imageUrl: null,
    startAt: start.at,
    endAt: end && !end.allDay && end.at > start.at ? end.at : null,
  }
  const clutter = importClutterReason({
    title: fields.title,
    description: fields.description,
    place: fields.place,
  })
  return { id: uid, fields: clutter === null ? fields : null }
}

export interface IcsFeedResult extends ExternalUpsertResult {
  feed: string
  fetched: number
  failed: boolean
}

/**
 * Imports upcoming shows from promoters' and venues' public calendar feeds
 * (`EVENTS_ICS_FEEDS`), hosted by the Tahti account. Each listing links to the
 * event's own page from the feed; events without one are left out. A feed that
 * fails to load leaves its rows alone.
 */
export async function processImportIcsEventsJob(
  prisma: PrismaClient,
  now: Date = new Date(),
  fetchText: FetchText = defaultFetchText,
  feeds: string[] = icsFeedUrls(),
): Promise<{ feeds: IcsFeedResult[] }> {
  const results: IcsFeedResult[] = []
  if (feeds.length === 0) return { feeds: results }
  const hostId = await tahtiHostId(prisma)
  if (!hostId) return { feeds: results }
  const horizon = now.getTime() + DAYS_AHEAD * 24 * 60 * 60 * 1000
  for (const feed of feeds) {
    const base = { feed: new URL(feed).hostname, fetched: 0, failed: false }
    let body: string
    try {
      body = await fetchText(feed)
    } catch {
      results.push({
        ...base,
        failed: true,
        imported: 0,
        updated: 0,
        cancelled: 0,
        skipped: 0,
        merged: 0,
      })
      continue
    }
    const upcoming = parseIcsEvents(body)
      .map((event) => toIcsEvent(event))
      .filter((event): event is ExternalEvent => event !== null)
      .filter(
        (event) =>
          !event.fields ||
          (event.fields.startAt >= now && event.fields.startAt.getTime() <= horizon),
      )
      .slice(0, EVENTS_PER_FEED)
    results.push({
      ...base,
      fetched: upcoming.length,
      ...(await upsertExternalEvents(prisma, hostId, icsSource(feed), upcoming, now)),
    })
  }
  console.log(JSON.stringify({ component: 'import-ics-events', feeds: results }))
  return { feeds: results }
}
