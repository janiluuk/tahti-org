// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { importClutterReason, MIN_AUDIENCE_AGE } from '../lib/event-import-filter.js'
import { pointInFinland } from './import-helsinki-music-events.js'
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
import { BILETTI_SOURCE, bilettiEvents } from './biletti-events.js'

export const KONEKELLARI_SOURCE = 'konekellari'
export const KLUBITUS_SOURCE = 'klubitus'
const KONEKELLARI_API = 'https://konekellari.fi/wp-json/konekellari/v1'
const KLUBITUS_BASE = 'https://klubitus.org'
const KLUBITUS_WEEKS_AHEAD = 9
const KLUBITUS_PAGES_PER_RUN = 80
const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search'
const GEOCODES_PER_RUN = 20
const GEOCODE_GAP_MS = 1100

export interface KonekellariEvent {
  id: number | string
  slug?: string | null
  title?: string | null
  start?: string | null
  end?: string | null
  venue_id?: number | string | null
  genres?: string[] | null
  ticket_url?: string | null
  price_text?: string | null
  image?: { src?: string | null } | null
  lineup?: Array<{ name?: string | null }> | null
  description_html?: string | null
}

export interface KonekellariVenue {
  id: number | string
  name?: string | null
  city?: string | null
  address?: string | null
}

function validDate(value: string | null | undefined): Date | null {
  if (!value) return null
  const date = new Date(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'))
  return Number.isNaN(date.getTime()) ? null : date
}

function text(value: string | null | undefined, max = 200): string {
  return plainExcerpt(value ?? '', max).trim()
}

function keepShow(fields: ExternalEventFields): ExternalEventFields | null {
  return importClutterReason({
    title: fields.title,
    description: fields.description,
    place: fields.place,
  }) === null
    ? fields
    : null
}

export function konekellariEventUrl(slug: string): string {
  return `https://konekellari.fi/tapahtuma/${encodeURIComponent(slug)}/`
}

/** Tahti listing fields for one Konekellari event, or null without a title,
 * venue, start time or page, or when it is not a show for listeners 15+. */
export function toKonekellariEvent(
  event: KonekellariEvent,
  venues: Map<string, KonekellariVenue>,
): ExternalEventFields | null {
  const title = text(event.title)
  const venue = event.venue_id == null ? undefined : venues.get(String(event.venue_id))
  const place = text(venue?.name)
  const startAt = validDate(event.start)
  if (!title || !place || !startAt || !event.slug) return null
  const names = (event.lineup ?? []).map((artist) => text(artist.name, 80)).filter(Boolean)
  const lineup = names.join(', ')
  const genres = (event.genres ?? []).filter(Boolean).join(', ')
  return keepShow({
    title,
    description: [
      text(event.description_html, 600),
      lineup && `Lineup: ${lineup}`,
      genres,
      event.price_text?.trim(),
      'Konekellari.fi',
    ]
      .filter(Boolean)
      .join('\n\n'),
    place,
    location: text(venue?.city, 100) || 'Suomi',
    eventUrl: konekellariEventUrl(event.slug),
    ticketUrl: event.ticket_url?.startsWith('http') ? event.ticket_url : null,
    imageUrl: event.image?.src?.startsWith('https://') ? event.image.src : null,
    startAt,
    endAt: validDate(event.end),
    latitude: null,
    longitude: null,
    lineup: names.map((name) => ({ name })),
  })
}

/** ISO 8601 year and week of a date, as Klubitus week pages use them. */
export function isoWeek(date: Date): { year: number; week: number } {
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7))
  const yearStart = Date.UTC(day.getUTCFullYear(), 0, 1)
  return {
    year: day.getUTCFullYear(),
    week: Math.ceil(((day.getTime() - yearStart) / 86_400_000 + 1) / 7),
  }
}

export function klubitusWeekUrls(now: Date, weeks = KLUBITUS_WEEKS_AHEAD): string[] {
  return Array.from({ length: weeks }, (_, index) => {
    const { year, week } = isoWeek(new Date(now.getTime() + index * 7 * 86_400_000))
    return `${KLUBITUS_BASE}/events/${year}/week/${week}`
  })
}

/** Event page paths ("/event/39866-alkucore") listed in a week page's
 * main column, leaving out the hot and new sidebars. */
export function klubitusEventPaths(html: string): string[] {
  const start = html.indexOf('id="content-center"')
  const end = html.indexOf('id="content-right"', start)
  const main = start < 0 ? '' : html.slice(start, end < 0 ? undefined : end)
  return [...new Set([...main.matchAll(/href="(\/event\/\d+(?:-[\w-]*)?)"/g)].map((m) => m[1]!))]
}

export interface KlubitusEvent {
  id: string
  fields: ExternalEventFields | null
}

/** Reads one Klubitus event page: title, times, age limit, venue, genres,
 * text and flyer. Null fields when a part is missing or the age limit is
 * under 15. */
const LINEUP_HEADER =
  /^(?:line[\s-]?up|esiintyj\u00e4t|artists|djs?|soittajat|lavalla|(?:mon|tues|wednes|thurs|fri|satur|sun)day|maanantai|tiistai|keskiviikko|torstai|perjantai|lauantai|sunnuntai)$/i
const NOT_A_NAME =
  /[\u20ac.!?,;]$|\u20ac|\d{1,2}[.:]\d{1,2}|\bK-?1[58]\b|[@#]|\/\/|\d{2}\s*-\s*\d{2}|\p{L}(?:katu|tie|kuja|v\u00e4yl\u00e4|polku)\s+\d|\b(?:liput|tickets?|ovet|doors|klo)\b/iu

const TRAILING_TAGS = /(?:\s*(?:\([^)]*\)|\[[^\]]*\]))+\s*$/

/** A line that reads as a sentence or tagline rather than a name. */
function proseLine(line: string): boolean {
  const words = line.split(/\s+/)
  return words.length >= 4 && words.filter((word) => /^\p{Ll}/u.test(word)).length >= 2
}

function lineupNames(line: string): string[] {
  return line
    .split(/\s+(?:b2b|vs\.?)\s+/i)
    .map((name) =>
      name
        .replace(TRAILING_TAGS, '')
        .replace(/\s+(?:live|dj[\s-]?set)$/i, '')
        .trim(),
    )
    .filter((name) => name.length >= 2 && name.length <= 60)
}

/** The performers in a Klubitus description: paragraphs made only of short
 * name lines, after dropping embeds, bare links and headers such as
 * "Line up:" or a weekday. b2b pairs are split and country, label or
 * "LIVE" tags dropped. Prose paragraphs never turn into names. */
export function klubitusLineup(bodyHtml: string, title = ''): string[] {
  const paragraphs = bodyHtml
    .replace(/<div class="audio">[\s\S]*?<\/div>/gi, '')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .split(/\n\s*\n/)
    .map((block) =>
      block
        .split('\n')
        .map((line) => text(line, 200).replace(/^[-\u2013\u2022*\s]+/, ''))
        .filter((line) => line && !/^https?:\/\/\S+$/i.test(line) && !/^\[[^\]]*\]$/.test(line))
        .filter((line) => !LINEUP_HEADER.test(line.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, ''))),
    )
  const names: string[] = []
  const heading = (line: string) =>
    line.toLowerCase() === title.toLowerCase() || proseLine(line.replace(TRAILING_TAGS, ''))
  for (const paragraph of paragraphs) {
    const start = paragraph.findIndex((line) => !heading(line))
    const lines = start < 0 ? [] : paragraph.slice(start)
    if (lines.length < 2) continue
    if (
      lines.some((line) => {
        const bare = line.replace(TRAILING_TAGS, '')
        return bare.length > 60 || NOT_A_NAME.test(bare) || proseLine(bare)
      })
    ) {
      continue
    }
    names.push(...lines.flatMap(lineupNames))
  }
  return [...new Set(names)].slice(0, 40)
}

export function parseKlubitusEvent(html: string, path: string): KlubitusEvent | null {
  const id = /^\/event\/(\d+)/.exec(path)?.[1]
  if (!id) return null
  const header = /<header id="title"[\s\S]*?<\/header>/.exec(html)?.[0] ?? ''
  const title = text(/<h1>([\s\S]*?)<\/h1>/.exec(header)?.[1])
  const times = [...header.matchAll(/datetime="(\d{4}-\d{2}-\d{2}T[^"]+)"/g)].map((m) => m[1]!)
  const startAt = validDate(times[0])
  const age = Number(/Age limit:\s*<strong>(\d+)/.exec(header)?.[1] ?? NaN)
  const venueMatch = /fa-map-marker"><\/i>\s*<strong>([\s\S]*?)<\/strong>\s*(?:,\s*([^<&]+))?/.exec(
    header,
  )
  const place = text(venueMatch?.[1])
  if (!title || !startAt || !place || (Number.isFinite(age) && age < MIN_AUDIENCE_AGE)) {
    return { id, fields: null }
  }
  const genres = text(/fa-music"><\/i>\s*<em>([\s\S]*?)<\/em>/.exec(header)?.[1], 120)
  const body = /<article>([\s\S]*?)<\/article>/.exec(html)?.[1] ?? ''
  const point = /"lat":"(-?[\d.]+)","long":"(-?[\d.]+)"/.exec(html)
  const flyer = /class="item active">[\s\S]*?<img src="(\/\/images\.klubitus\.org\/[^"]+)"/.exec(
    html,
  )?.[1]
  return {
    id,
    fields: keepShow({
      title,
      description: [text(body.replace(/<br\s*\/?>/gi, '\n'), 600), genres, 'Klubitus.org']
        .filter(Boolean)
        .join('\n\n'),
      place,
      location: text(venueMatch?.[2], 100) || 'Suomi',
      eventUrl: `${KLUBITUS_BASE}${path}`,
      ticketUrl: null,
      imageUrl: flyer ? `https:${flyer}` : null,
      startAt,
      endAt: validDate(times[1]),
      ...pointInFinland(point?.[2], point?.[1]),
      lineup: klubitusLineup(body, title).map((name) => ({ name })),
    }),
  }
}

export interface ClubSourceResult extends ExternalUpsertResult {
  fetched: number
  failed: boolean
}

export interface ClubImportResult {
  konekellari: ClubSourceResult
  klubitus: ClubSourceResult
  biletti: ClubSourceResult
}

function emptyResult(): ClubSourceResult {
  return { fetched: 0, failed: false, imported: 0, updated: 0, cancelled: 0, skipped: 0, merged: 0 }
}

async function konekellariEvents(
  fetchText: FetchText,
): Promise<Array<ExternalEvent & { address: string }>> {
  const [events, venues] = await Promise.all([
    fetchText(`${KONEKELLARI_API}/events`).then((body) => JSON.parse(body) as KonekellariEvent[]),
    fetchText(`${KONEKELLARI_API}/venues`).then((body) => JSON.parse(body) as KonekellariVenue[]),
  ])
  const byId = new Map(venues.map((venue) => [String(venue.id), venue]))
  return events.map((event) => {
    const venue = event.venue_id == null ? undefined : byId.get(String(event.venue_id))
    return {
      id: String(event.id),
      fields: toKonekellariEvent(event, byId),
      address: [text(venue?.address, 120), text(venue?.city, 80)].filter(Boolean).join(', '),
    }
  })
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Fills in coordinates for listings whose source gave only an address: first
 * from an earlier listing at the same place, then from OpenStreetMap's
 * Nominatim (at most 20 lookups a run, one a second, per its usage policy).
 */
export async function placeEvents(
  prisma: PrismaClient,
  events: Array<ExternalEvent & { address?: string }>,
  fetchText: FetchText,
  wait: (ms: number) => Promise<void> = sleep,
): Promise<number> {
  const missing = events.filter((event) => event.fields && event.fields.latitude == null)
  if (missing.length === 0) return 0
  const known = await prisma.artistEvent.findMany({
    where: {
      latitude: { not: null },
      place: { in: [...new Set(missing.map((event) => event.fields!.place))] },
    },
    select: { place: true, location: true, latitude: true, longitude: true },
  })
  const cache = new Map<string, { latitude: number | null; longitude: number | null }>(
    known.map((row) => [
      `${row.place}|${row.location}`.toLowerCase(),
      { latitude: row.latitude, longitude: row.longitude },
    ]),
  )
  let lookups = 0
  let placed = 0
  for (const event of missing) {
    const fields = event.fields!
    const key = `${fields.place}|${fields.location}`.toLowerCase()
    let point = cache.get(key)
    if (!point && event.address && lookups < GEOCODES_PER_RUN) {
      if (lookups > 0) await wait(GEOCODE_GAP_MS)
      lookups++
      try {
        const query = new URLSearchParams({
          q: event.address,
          format: 'jsonv2',
          limit: '1',
          countrycodes: 'fi',
        })
        const [hit] = JSON.parse(await fetchText(`${NOMINATIM_URL}?${query}`)) as Array<{
          lat?: string
          lon?: string
        }>
        point = pointInFinland(hit?.lon, hit?.lat)
      } catch {
        point = { latitude: null, longitude: null }
      }
      cache.set(key, point)
    }
    if (point?.latitude != null) {
      fields.latitude = point.latitude
      fields.longitude = point.longitude
      placed++
    }
  }
  return placed
}

async function klubitusEvents(fetchText: FetchText, now: Date): Promise<ExternalEvent[]> {
  const paths: string[] = []
  for (const url of klubitusWeekUrls(now)) {
    for (const path of klubitusEventPaths(await fetchText(url))) {
      if (!paths.includes(path)) paths.push(path)
    }
  }
  const events: ExternalEvent[] = []
  for (const path of paths.slice(0, KLUBITUS_PAGES_PER_RUN)) {
    try {
      const event = parseKlubitusEvent(await fetchText(`${KLUBITUS_BASE}${path}`), path)
      if (event) events.push(event)
    } catch {
      continue
    }
  }
  return events
}

/**
 * Imports upcoming club nights from Konekellari's public events API, the
 * Klubitus.org calendar and biletti.fi's music pages (with ticket state),
 * hosted by the Tahti account. Each listing links back
 * to its page on the source site. A source that fails leaves its rows alone.
 */
export async function processImportClubEventsJob(
  prisma: PrismaClient,
  now: Date = new Date(),
  fetchText: FetchText = defaultFetchText,
  wait: (ms: number) => Promise<void> = sleep,
): Promise<ClubImportResult> {
  const result: ClubImportResult = {
    konekellari: emptyResult(),
    klubitus: emptyResult(),
    biletti: emptyResult(),
  }
  const hostId = await tahtiHostId(prisma)
  if (!hostId) return result
  const sources: Array<[keyof ClubImportResult, string, () => Promise<ExternalEvent[]>]> = [
    ['konekellari', KONEKELLARI_SOURCE, () => konekellariEvents(fetchText)],
    ['klubitus', KLUBITUS_SOURCE, () => klubitusEvents(fetchText, now)],
    ['biletti', BILETTI_SOURCE, () => bilettiEvents(fetchText)],
  ]
  for (const [key, source, load] of sources) {
    let events: ExternalEvent[]
    try {
      events = await load()
    } catch {
      result[key].failed = true
      continue
    }
    const upcoming = events.filter((event) => !event.fields || event.fields.startAt >= now)
    await placeEvents(prisma, upcoming, fetchText, wait)
    result[key] = {
      ...result[key],
      fetched: upcoming.length,
      ...(await upsertExternalEvents(prisma, hostId, source, upcoming, now)),
    }
  }
  console.log(JSON.stringify({ component: 'import-club-events', ...result }))
  return result
}
