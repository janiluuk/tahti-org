// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { importClutterReason } from '../lib/event-import-filter.js'
import { fetchText, plainExcerpt } from '../lib/music-feeds.js'

const SOURCE_PREFIX = 'linkedevents-'
export const HELSINKI_EVENTS_SOURCE = `${SOURCE_PREFIX}helsinki`
/** YSO concepts "musiikki" (music), "konsertit" (concerts) and
 * "musiikkikeikat" (gigs) in the Linked Events vocabulary. */
export const DEFAULT_KEYWORDS = ['yso:p1808', 'yso:p11185', 'yso:p24765']
/** Exhibitions, art exhibitions, courses and workshops tagged with music are
 * not shows. */
const NOT_A_SHOW_KEYWORDS = new Set([
  'yso:p5121',
  'yso:p6889',
  'yso:p9270',
  'kulke:732',
  'yso:p39927',
])
/** Anything running this long is an exhibition or a season, not a night out. */
const MAX_SHOW_SPAN_MS = 3 * 24 * 60 * 60 * 1000
/** Municipalities the city's Linked Events API covers through its `division` filter. */
export const DEFAULT_DIVISIONS = ['helsinki', 'espoo', 'vantaa']
const API_URL = 'https://api.hel.fi/linkedevents/v1/event/'
/** Espoo runs its own Linked Events instance with events the city of
 * Helsinki's API does not carry. */
export const ESPOO_API_URL = 'https://api.espoo.fi/events/v1/event/'
export const ESPOO_EVENTS_SOURCE = `${SOURCE_PREFIX}espooevents`
export const EVENTS_WINDOW_DAYS = 60
export const EVENTS_PER_RUN = 400
const MAX_PAGES = 10
const REFRESH_LOOKUPS_PER_RUN = 50
const FETCH_ATTEMPTS = 3
const FETCH_BACKOFF_MS = 1500
const HOST_USERNAME = 'tahti'
const ATTRIBUTION = 'Lähde: Helsingin kaupungin tapahtumarajapinta (Linked Events), CC BY 4.0.'
const ESPOO_ATTRIBUTION = 'Lähde: Espoon kaupungin tapahtumarajapinta (Linked Events), CC BY 4.0.'
/** A listing that ended this recently can still be the first night of a run. */
const RUN_LOOKBACK_MS = 36 * 60 * 60 * 1000
/** Shows that end after midnight belong to the night they started. */
const NIGHT_ROLLOVER_MS = 6 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
/** A rescheduled event carries its new start time; a postponed one has none yet. */
const LIVE_STATUSES = new Set(['EventScheduled', 'EventRescheduled'])

type Localized = { fi?: string | null; en?: string | null; sv?: string | null } | null

export interface LinkedEvent {
  id: string
  name: Localized
  short_description?: Localized
  start_time: string | null
  end_time?: string | null
  event_status?: string | null
  super_event_type?: string | null
  info_url?: Localized
  offers?: Array<{
    info_url?: Localized
    is_free?: boolean | null
    price?: Localized
  }> | null
  images?: Array<{ url?: string | null }>
  location?: {
    name?: Localized
    address_locality?: Localized
    position?: { coordinates?: number[] | null } | null
  } | null
  keywords?: Array<{ '@id'?: string | null }> | null
  audience?: Array<{ '@id'?: string | null }> | null
  audience_max_age?: number | null
}

function tagIds(tags: LinkedEvent['keywords']): string[] {
  return (tags ?? [])
    .map((keyword) => (keyword['@id'] ?? '').replace(/\/+$/, '').split('/').pop() ?? '')
    .filter(Boolean)
}

function keywordIds(event: LinkedEvent): string[] {
  return tagIds(event.keywords)
}

/** Exhibitions, courses and workshops, or anything spanning several days. */
export function isNotAShow(event: LinkedEvent): boolean {
  if (keywordIds(event).some((id) => NOT_A_SHOW_KEYWORDS.has(id))) return true
  if (!event.start_time || !event.end_time) return false
  const span = new Date(event.end_time).getTime() - new Date(event.start_time).getTime()
  return Number.isFinite(span) && span >= MAX_SHOW_SPAN_MS
}

function pick(value: Localized | undefined): string {
  return (value?.fi || value?.en || value?.sv || '').trim()
}

/** Baby, children and family programme (by keyword, audience, age limit or
 * title), care-home sing-alongs, courses and other community items that carry
 * a music tag but are not shows for listeners 15 and over. */
export function isImportClutter(event: LinkedEvent): boolean {
  return (
    importClutterReason({
      title: pick(event.name),
      description: pick(event.short_description),
      place: pick(event.location?.name),
      keywordIds: keywordIds(event),
      audienceIds: tagIds(event.audience),
      audienceMaxAge: event.audience_max_age ?? null,
    }) !== null
  )
}

export interface LinkedEventsSource {
  /** Stored as ArtistEvent.externalSource. */
  tag: string
  /** Municipality filter on the API; null for a city's own instance. */
  division: string | null
  keywords: string[]
  /** Location when an event has no address locality. */
  locality: string
  /** Event list endpoint of the Linked Events instance. */
  apiUrl: string
  /** Public page for an event without its own info link; the id is appended. */
  eventPageUrl: string
  attribution: string
}

function envOff(value: string | undefined): boolean {
  return ['0', 'false', 'off', 'no'].includes((value ?? '').trim().toLowerCase())
}

function envList(value: string | undefined, fallback: string[]): string[] {
  const items = (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  return items.length > 0 ? items : fallback
}

/** One source per municipality in `LINKED_EVENTS_DIVISIONS` on the city of
 * Helsinki's API, plus Espoo's own instance unless `LINKED_EVENTS_ESPOO_API`
 * is off. Each is queried with the `LINKED_EVENTS_KEYWORDS` (any matches). */
export function linkedEventsSources(env: NodeJS.ProcessEnv = process.env): LinkedEventsSource[] {
  const keywords = envList(env.LINKED_EVENTS_KEYWORDS, DEFAULT_KEYWORDS)
  const divisions = envList(env.LINKED_EVENTS_DIVISIONS, DEFAULT_DIVISIONS)
    .map((division) => division.toLowerCase())
    .filter((division) => /^[a-z_-]+$/.test(division))
  const sources: LinkedEventsSource[] = [...new Set(divisions)].map((division) => ({
    tag: `${SOURCE_PREFIX}${division}`,
    division,
    keywords,
    locality: division.charAt(0).toUpperCase() + division.slice(1),
    apiUrl: API_URL,
    eventPageUrl: 'https://tapahtumat.hel.fi/fi/events/',
    attribution: ATTRIBUTION,
  }))
  if (!envOff(env.LINKED_EVENTS_ESPOO_API)) {
    sources.push({
      tag: ESPOO_EVENTS_SOURCE,
      division: null,
      keywords,
      locality: 'Espoo',
      apiUrl: ESPOO_API_URL,
      eventPageUrl: 'https://www.espoo.fi/fi/tapahtumat/',
      attribution: ESPOO_ATTRIBUTION,
    })
  }
  return sources
}

/** Imported events go live straight away unless `EVENTS_IMPORT_PUBLISH` is
 * off, in which case they wait as drafts for the board. */
export function publishImportedEvents(env: NodeJS.ProcessEnv = process.env): boolean {
  return !envOff(env.EVENTS_IMPORT_PUBLISH)
}

export interface ImportedEventFields {
  title: string
  description: string
  place: string
  location: string
  eventUrl: string
  ticketUrl: string | null
  imageUrl: string | null
  startAt: Date
  endAt: Date | null
  latitude: number | null
  longitude: number | null
  priceText: string | null
  isFree: boolean | null
}

const FREE_PRICE_TEXT =
  /^(?:0(?:[.,]00?)?\s*(?:€|e|eur(?:oa)?)?|vapaa pääsy|vapaa sisäänpääsy|ilmainen|maksuton|fri entré|free(?:\s+(?:entry|admission))?)$/iu

/** Price from Linked Events `offers[]`: prefers an explicit paid price,
 * otherwise honours `is_free` or a free-entry price string. */
export function linkedEventPrice(offers: LinkedEvent['offers']): {
  priceText: string | null
  isFree: boolean | null
} {
  if (!offers || offers.length === 0) return { priceText: null, isFree: null }
  let sawFree = false
  for (const offer of offers) {
    const raw = plainExcerpt(pick(offer.price), 120)
    if (raw) {
      if (FREE_PRICE_TEXT.test(raw)) {
        sawFree = true
        continue
      }
      return { priceText: raw, isFree: false }
    }
    if (offer.is_free === true) sawFree = true
  }
  return sawFree ? { priceText: null, isFree: true } : { priceText: null, isFree: null }
}

/** Latitude and longitude of a GeoJSON point inside Finland and nearby, or
 * nulls. */
export function pointInFinland(
  lng: unknown,
  lat: unknown,
): { latitude: number | null; longitude: number | null } {
  const latitude = Number(lat)
  const longitude = Number(lng)
  return Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude > 59 &&
    latitude < 71 &&
    longitude > 19 &&
    longitude < 32
    ? { latitude, longitude }
    : { latitude: null, longitude: null }
}

/** Espoo's API names the municipality ("Espoon kaupunki") instead of the town. */
function townName(locality: string): string {
  return /\b(kaupunki|stad|city)\b/i.test(locality) ? '' : locality
}

type EventOrigin = Pick<LinkedEventsSource, 'locality' | 'eventPageUrl' | 'attribution'>

const HELSINKI_ORIGIN: EventOrigin = {
  locality: 'Helsinki',
  eventPageUrl: 'https://tapahtumat.hel.fi/fi/events/',
  attribution: ATTRIBUTION,
}

/** Event fields for one Linked Events entry, or null when it should not be
 * imported (umbrella series, cancelled or postponed, an exhibition, course or
 * multi-day run, no title, place or start time). */
export function toImportedEvent(
  event: LinkedEvent,
  origin: string | EventOrigin = HELSINKI_ORIGIN,
): ImportedEventFields | null {
  const from = typeof origin === 'string' ? { ...HELSINKI_ORIGIN, locality: origin } : origin
  if (event.super_event_type) return null
  if (event.event_status && !LIVE_STATUSES.has(event.event_status)) return null
  if (isNotAShow(event)) return null
  const title = pick(event.name)
  const place = pick(event.location?.name)
  if (!title || !place || !event.start_time) return null
  if (isImportClutter(event)) return null
  const startAt = new Date(event.start_time)
  if (Number.isNaN(startAt.getTime())) return null
  const endAt = event.end_time ? new Date(event.end_time) : null
  const summary = plainExcerpt(pick(event.short_description), 400)
  return {
    title: title.slice(0, 200),
    description: [summary, from.attribution].filter(Boolean).join('\n\n'),
    place: place.slice(0, 200),
    location: townName(pick(event.location?.address_locality)) || from.locality,
    eventUrl: pick(event.info_url) || `${from.eventPageUrl}${encodeURIComponent(event.id)}`,
    ticketUrl: (event.offers ?? []).map((offer) => pick(offer.info_url)).find(Boolean) ?? null,
    imageUrl: event.images?.find((image) => image.url)?.url ?? null,
    startAt,
    endAt: endAt && !Number.isNaN(endAt.getTime()) ? endAt : null,
    ...pointInFinland(
      event.location?.position?.coordinates?.[0],
      event.location?.position?.coordinates?.[1],
    ),
    ...linkedEventPrice(event.offers),
  }
}

export interface ImportHelsinkiEventsResult {
  imported: number
  skipped: number
  collapsed: number
  overCap: number
  updated: number
  cancelled: number
  removed: number
  /** Listings imported earlier that are baby, children, care-home or community programme and were deleted. */
  clutterRemoved: number
  /** Drafts from earlier runs that went live now that imports publish. */
  published: number
  /** New listings linked to a verified venue in Tahti's directory. */
  linkedToVenue: number
  sources: Record<string, { fetched: number; imported: number }>
  hostMissing: boolean
}

type FetchJson = (url: string) => Promise<unknown>

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Linked Events is a shared public service; retry transient failures with a
 * growing delay before giving up (and failing the run, which changes nothing). */
export async function fetchJsonWithRetry(
  url: string,
  wait: (ms: number) => Promise<void> = sleep,
): Promise<unknown> {
  let lastError: unknown
  for (let attempt = 0; attempt < FETCH_ATTEMPTS; attempt++) {
    try {
      return JSON.parse(await fetchText(url, 'application/json'))
    } catch (error) {
      lastError = error
      if (error instanceof Error && error.message === 'HTTP 404') throw error
      if (attempt < FETCH_ATTEMPTS - 1) await wait(FETCH_BACKOFF_MS * 3 ** attempt)
    }
  }
  throw lastError
}

function eventsPerRun(): number {
  const configured = Number(process.env.HELSINKI_EVENTS_PER_RUN)
  return Number.isInteger(configured) && configured > 0 ? configured : EVENTS_PER_RUN
}

/** Cancelled upstream or deleted: the listing should not stay as scheduled. */
function isCancelled(event: LinkedEvent & { deleted?: boolean }): boolean {
  return event.deleted === true || event.event_status === 'EventCancelled'
}

function sameInstant(a: Date | null, b: Date | null): boolean {
  return (a?.getTime() ?? null) === (b?.getTime() ?? null)
}

interface KnownRow {
  id: string
  externalSource: string | null
  externalId: string | null
  status: 'DRAFT' | 'PUBLISHED' | 'CANCELLED'
  title: string
  startAt: Date
  endAt: Date | null
  place: string | null
  location: string | null
  latitude?: number | null
  priceText?: string | null
  isFree?: boolean | null
  description?: string | null
  /** Set on a listing that was live; a draft that has one was hidden by the
   * board and is never published again by the import. */
  publishedAt?: Date | null
}

/** Applies upstream changes to rows imported earlier: moves a rescheduled show,
 * cancels one the city cancelled or deleted. Only schedule and place are
 * overwritten, so titles and text the board edited stay. A drafted listing
 * that was cancelled is dropped; a published one is marked cancelled. */
async function refreshKnownRow(
  prisma: PrismaClient,
  row: KnownRow,
  upstream: (LinkedEvent & { deleted?: boolean }) | null,
  now: Date,
  origin: EventOrigin,
): Promise<'updated' | 'cancelled' | 'removed' | 'clutter' | 'unchanged'> {
  if (!upstream || isCancelled(upstream)) {
    if (!upstream && row.status === 'CANCELLED') return 'unchanged'
    if (row.status === 'DRAFT') {
      await prisma.artistEvent.delete({ where: { id: row.id } })
      return 'removed'
    }
    if (row.status === 'PUBLISHED') {
      await prisma.artistEvent.update({ where: { id: row.id }, data: { status: 'CANCELLED' } })
      return 'cancelled'
    }
    return 'unchanged'
  }
  if (row.status === 'CANCELLED') return 'unchanged'
  if (isImportClutter(upstream)) {
    const deleted = await prisma.artistEvent.deleteMany({
      where: { id: row.id, comments: { none: {} } },
    })
    return deleted.count > 0 ? 'clutter' : 'unchanged'
  }
  const fields = toImportedEvent(upstream, origin)
  if (!fields || fields.startAt < now) return 'unchanged'
  // A collapsed multi-night run ends with its last night; keep that end while
  // the first night has not moved.
  const keepRunEnd =
    sameInstant(fields.startAt, row.startAt) &&
    row.endAt !== null &&
    (fields.endAt === null || row.endAt > fields.endAt)
  const endAt = keepRunEnd ? row.endAt : fields.endAt
  if (
    sameInstant(fields.startAt, row.startAt) &&
    sameInstant(endAt, row.endAt) &&
    fields.place === row.place &&
    fields.location === row.location &&
    (fields.latitude === null || fields.latitude === row.latitude) &&
    (fields.priceText === null || fields.priceText === (row.priceText ?? null)) &&
    (fields.isFree === null || fields.isFree === (row.isFree ?? null))
  ) {
    return 'unchanged'
  }
  await prisma.artistEvent.update({
    where: { id: row.id },
    data: {
      startAt: fields.startAt,
      endAt,
      place: fields.place,
      location: fields.location,
      ...(fields.latitude === null
        ? {}
        : { latitude: fields.latitude, longitude: fields.longitude }),
      ...(fields.priceText === null ? {} : { priceText: fields.priceText }),
      ...(fields.isFree === null ? {} : { isFree: fields.isFree }),
    },
  })
  return 'updated'
}

export interface Candidate {
  id: string
  source: LinkedEventsSource
  fields: ImportedEventFields
  /** Upstream gave an info or ticket page, not only the city's fallback link. */
  hasLink: boolean
}

const helsinkiDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Helsinki',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/** Day number of the Helsinki night an instant belongs to. */
function nightOf(at: Date): number {
  const date = helsinkiDate.format(new Date(at.getTime() - NIGHT_ROLLOVER_MS))
  return Math.round(Date.parse(`${date}T00:00:00Z`) / DAY_MS)
}

/** Case, accents, punctuation and spacing differ between the cities' copies
 * of the same show. */
function looseText(value: string | null): string {
  return (value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/** Venue in Tahti's directory for an imported place: same name (loosely)
 * and the same town, so an imported gig shows on the venue's page. */
export function venueMatcher(
  venues: Array<{ id: string; name: string; city: string }>,
): (place: string, location: string) => string | null {
  const byName = new Map<string, Array<{ id: string; city: string }>>()
  for (const venue of venues) {
    const key = looseText(venue.name)
    if (!key) continue
    byName.set(key, [...(byName.get(key) ?? []), { id: venue.id, city: looseText(venue.city) }])
  }
  return (place, location) => {
    const candidates = byName.get(looseText(place)) ?? []
    const town = looseText(location)
    const match = candidates.filter((venue) => !venue.city || !town || venue.city === town)
    return match.length === 1 ? match[0]!.id : null
  }
}

function runKey(title: string, place: string | null): string {
  return `${looseText(title)}\u0000${looseText(place)}`
}

function later(a: Date | null, b: Date): Date {
  return a && a > b ? a : b
}

export interface CollapsedRuns {
  kept: Candidate[]
  collapsed: number
  /** Listings imported earlier whose run gained nights: row id -> new end. */
  extendedRows: Map<string, Date>
}

/**
 * Folds a multi-night run (same title and place on the same or the next
 * night) into its first night, whose end moves to the last night's end. A run
 * that began in an earlier import continues that listing, so the second night
 * is not imported the day after the first one passed.
 */
export function collapseMultiNightRuns(
  candidates: Candidate[],
  knownRows: Pick<KnownRow, 'id' | 'title' | 'place' | 'startAt' | 'endAt'>[],
): CollapsedRuns {
  type Item =
    | { kind: 'row'; row: (typeof knownRows)[number]; startAt: Date }
    | { kind: 'candidate'; candidate: Candidate; startAt: Date }
  const groups = new Map<string, Item[]>()
  const add = (key: string, item: Item) => {
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  for (const row of knownRows)
    add(runKey(row.title, row.place), { kind: 'row', row, startAt: row.startAt })
  for (const candidate of candidates) {
    add(runKey(candidate.fields.title, candidate.fields.place), {
      kind: 'candidate',
      candidate,
      startAt: candidate.fields.startAt,
    })
  }

  const dropped = new Set<Candidate>()
  const extendedRows = new Map<string, Date>()
  for (const group of groups.values()) {
    group.sort(
      (a, b) =>
        a.startAt.getTime() - b.startAt.getTime() ||
        (a.kind === 'row' ? -1 : 0) - (b.kind === 'row' ? -1 : 0),
    )
    let head: Item | null = null
    let headEnd: Date | null = null
    let lastNight = Number.NEGATIVE_INFINITY
    for (const item of group) {
      const night = nightOf(item.startAt)
      if (head && item.kind === 'candidate' && night - lastNight <= 1) {
        const fields = item.candidate.fields
        dropped.add(item.candidate)
        headEnd = later(headEnd, fields.endAt ?? fields.startAt)
        lastNight = Math.max(lastNight, nightOf(headEnd))
        if (head.kind === 'candidate') head.candidate.fields.endAt = headEnd
        else extendedRows.set(head.row.id, headEnd)
        continue
      }
      head = item
      headEnd = item.kind === 'row' ? item.row.endAt : item.candidate.fields.endAt
      lastNight = Math.max(night, headEnd ? nightOf(headEnd) : night)
    }
  }
  return {
    kept: candidates.filter((candidate) => !dropped.has(candidate)),
    collapsed: dropped.size,
    extendedRows,
  }
}

/**
 * Order for the per-run cap: events with an image first, then those with an
 * info or ticket page, then spread across venues (every venue's first event
 * before any venue's second), then by start time.
 */
export function rankCandidates(candidates: Candidate[]): Candidate[] {
  const byStart = [...candidates].sort(
    (a, b) => a.fields.startAt.getTime() - b.fields.startAt.getTime(),
  )
  const tier = (candidate: Candidate) =>
    (candidate.fields.imageUrl ? 0 : 2) + (candidate.hasLink ? 0 : 1)
  const seenAtVenue = new Map<string, number>()
  const venueTurn = new Map<Candidate, number>()
  for (const candidate of byStart) {
    const key = `${tier(candidate)}\u0000${candidate.fields.place.toLowerCase()}`
    const turn = seenAtVenue.get(key) ?? 0
    seenAtVenue.set(key, turn + 1)
    venueTurn.set(candidate, turn)
  }
  return byStart
    .map((candidate, index) => ({ candidate, index }))
    .sort(
      (a, b) =>
        tier(a.candidate) - tier(b.candidate) ||
        venueTurn.get(a.candidate)! - venueTurn.get(b.candidate)! ||
        a.index - b.index,
    )
    .map(({ candidate }) => candidate)
}

interface SourceFetch {
  source: LinkedEventsSource
  events: LinkedEvent[]
  /** More upcoming events exist than were fetched. */
  partial: boolean
}

/** `start` matches anything still running, so long-running items that began
 * earlier fill the first pages; page on until enough upcoming events remain. */
async function fetchSource(
  source: LinkedEventsSource,
  now: Date,
  perRun: number,
  fetchJson: FetchJson,
): Promise<SourceFetch> {
  const end = new Date(now.getTime() + EVENTS_WINDOW_DAYS * DAY_MS)
  const params = new URLSearchParams({
    keyword: source.keywords.join(','),
    ...(source.division ? { division: source.division } : {}),
    start: now.toISOString().slice(0, 10),
    end: end.toISOString().slice(0, 10),
    sort: 'start_time',
    page_size: String(Math.min(100, perRun)),
    include: 'location',
    // Recurring and umbrella "series" parents are not concerts themselves.
    super_event_type: 'none',
  })
  const events: LinkedEvent[] = []
  let url: string | null = `${source.apiUrl}?${params}`
  for (let page = 0; url && page < MAX_PAGES && events.length < perRun; page++) {
    const json = (await fetchJson(url)) as {
      data?: LinkedEvent[]
      meta?: { next?: string | null }
    }
    for (const event of json.data ?? []) {
      if (event.start_time && new Date(event.start_time) >= now) events.push(event)
    }
    const next = json.meta?.next ?? null
    url = next && next.startsWith(source.apiUrl) ? next : null
  }
  return { source, events, partial: url !== null || events.length >= perRun }
}

/**
 * Imports upcoming music events in the configured municipalities from the
 * cities' open Linked Events APIs, hosted by the Tahti account and published
 * straight away (drafts for the board when `EVENTS_IMPORT_PUBLISH` is off).
 * Every source shares one per-run cap, filled best-ranked first.
 * (externalSource, externalId) prevents duplicates; an event already imported
 * under another source, or the same show (title, place, night) from another
 * city's copy, is not imported again.
 */
export async function processImportHelsinkiMusicEventsJob(
  prisma: PrismaClient,
  now: Date = new Date(),
  fetchJson: FetchJson = fetchJsonWithRetry,
  sources: LinkedEventsSource[] = linkedEventsSources(),
): Promise<ImportHelsinkiEventsResult> {
  const sourceCounts = Object.fromEntries(
    sources.map((source) => [source.tag, { fetched: 0, imported: 0 }]),
  )
  const host = await prisma.user.findUnique({
    where: { username: HOST_USERNAME },
    select: { id: true },
  })
  if (!host) {
    console.warn(
      JSON.stringify({
        component: 'import-helsinki-music-events',
        msg: `host account "${HOST_USERNAME}" missing, nothing imported`,
      }),
    )
    return {
      imported: 0,
      skipped: 0,
      collapsed: 0,
      overCap: 0,
      updated: 0,
      cancelled: 0,
      removed: 0,
      clutterRemoved: 0,
      published: 0,
      linkedToVenue: 0,
      sources: sourceCounts,
      hostMissing: true,
    }
  }

  const perRun = eventsPerRun()
  const fetches: SourceFetch[] = []
  for (const source of sources) {
    const fetched = await fetchSource(source, now, perRun, fetchJson)
    sourceCounts[source.tag]!.fetched = fetched.events.length
    fetches.push(fetched)
  }
  const fetchedEvents = fetches.flatMap((fetched) => fetched.events)

  const rows = (await prisma.artistEvent.findMany({
    where: {
      externalSource: { startsWith: SOURCE_PREFIX },
      OR: [
        { externalId: { in: fetchedEvents.map((event) => event.id) } },
        { startAt: { gte: now }, status: { in: ['DRAFT', 'PUBLISHED'] } },
        {
          status: { in: ['DRAFT', 'PUBLISHED'] },
          OR: [
            { startAt: { gte: new Date(now.getTime() - RUN_LOOKBACK_MS) } },
            { endAt: { gte: new Date(now.getTime() - RUN_LOOKBACK_MS) } },
          ],
        },
      ],
    },
    select: {
      id: true,
      externalSource: true,
      externalId: true,
      status: true,
      title: true,
      startAt: true,
      endAt: true,
      place: true,
      location: true,
      latitude: true,
      priceText: true,
      isFree: true,
      description: true,
      publishedAt: true,
    },
  })) as KnownRow[]
  const seen = new Set(rows.map((row) => row.externalId))

  let skipped = 0
  const candidates: Candidate[] = []
  for (const { source, events } of fetches) {
    for (const event of events) {
      const fields = toImportedEvent(event, source)
      if (!fields || seen.has(event.id) || fields.startAt < now) {
        skipped++
        continue
      }
      seen.add(event.id)
      candidates.push({
        id: event.id,
        source,
        fields,
        hasLink: Boolean(pick(event.info_url) || fields.ticketUrl),
      })
    }
  }

  const counts = { updated: 0, cancelled: 0, removed: 0 }
  const byId = new Map(fetchedEvents.map((event) => [event.id, event]))
  const coverage = new Map(
    fetches
      .filter((fetched) => fetched.events.length > 0)
      .map((fetched) => [
        fetched.source.tag,
        {
          source: fetched.source,
          partial: fetched.partial,
          lastStart: new Date(fetched.events[fetched.events.length - 1]!.start_time!),
        },
      ]),
  )
  let lookups = 0
  const closed = new Set<string>()
  const clutterIds = rows
    .filter(
      (row) =>
        row.status !== 'CANCELLED' &&
        importClutterReason({
          title: row.title,
          place: row.place,
          description: row.description,
        }) !== null,
    )
    .map((row) => row.id)
  let clutterRemoved = 0
  if (clutterIds.length > 0) {
    const gone = await prisma.artistEvent.findMany({
      where: {
        id: { in: clutterIds },
        externalSource: { startsWith: SOURCE_PREFIX },
        comments: { none: {} },
      },
      select: { id: true },
    })
    const removable = gone.map((row) => row.id)
    if (removable.length > 0) {
      const deleted = await prisma.artistEvent.deleteMany({ where: { id: { in: removable } } })
      clutterRemoved += deleted.count
      for (const id of removable) closed.add(id)
    }
  }
  for (const row of rows) {
    if (closed.has(row.id)) continue
    const covered = row.externalSource ? coverage.get(row.externalSource) : undefined
    // A source that returned nothing (or is switched off) never changes its rows.
    if (!covered || !row.externalId || row.startAt < now) continue
    let upstream: (LinkedEvent & { deleted?: boolean }) | null | undefined = byId.get(
      row.externalId,
    )
    if (!upstream) {
      if (
        (covered.partial && row.startAt > covered.lastStart) ||
        lookups >= REFRESH_LOOKUPS_PER_RUN
      )
        continue
      lookups++
      try {
        upstream = (await fetchJson(
          `${covered.source.apiUrl}${encodeURIComponent(row.externalId)}/?include=location`,
        )) as LinkedEvent & { deleted?: boolean }
      } catch (error) {
        if (error instanceof Error && error.message === 'HTTP 404') upstream = null
        else continue
      }
    }
    const outcome = await refreshKnownRow(prisma, row, upstream, now, covered.source)
    if (outcome === 'clutter') {
      clutterRemoved++
      closed.add(row.id)
    } else if (outcome !== 'unchanged') counts[outcome]++
    if (outcome === 'cancelled' || outcome === 'removed') closed.add(row.id)
  }

  const runs = collapseMultiNightRuns(
    candidates,
    rows.filter((row) => row.status !== 'CANCELLED' && !closed.has(row.id)),
  )
  for (const [id, endAt] of runs.extendedRows) {
    await prisma.artistEvent.update({ where: { id }, data: { endAt } })
  }
  const publish = publishImportedEvents()
  let published = 0
  if (publish) {
    const waiting = rows.filter(
      (row) =>
        row.status === 'DRAFT' && !row.publishedAt && row.startAt >= now && !closed.has(row.id),
    )
    if (waiting.length > 0) {
      const promoted = await prisma.artistEvent.updateMany({
        where: { id: { in: waiting.map((row) => row.id) }, status: 'DRAFT', publishedAt: null },
        data: { status: 'PUBLISHED', publishedAt: now },
      })
      published = promoted.count
    }
  }
  const ranked = rankCandidates(runs.kept)
  const chosen = ranked.slice(0, perRun)
  const venueFor = venueMatcher(
    chosen.length > 0
      ? await prisma.venue.findMany({
          where: { verifiedAt: { not: null } },
          select: { id: true, name: true, city: true },
        })
      : [],
  )
  let linkedToVenue = 0
  for (const candidate of chosen) {
    const venueId = venueFor(candidate.fields.place, candidate.fields.location)
    if (venueId) linkedToVenue++
    await prisma.artistEvent.create({
      data: {
        ...candidate.fields,
        venueId,
        userId: host.id,
        timezone: 'Europe/Helsinki',
        status: publish ? 'PUBLISHED' : 'DRAFT',
        publishedAt: publish ? now : null,
        externalSource: candidate.source.tag,
        externalId: candidate.id,
      },
    })
    sourceCounts[candidate.source.tag]!.imported++
  }
  const imported = chosen.length
  const overCap = ranked.length - chosen.length

  console.log(
    JSON.stringify({
      component: 'import-helsinki-music-events',
      msg: `imported ${imported} ${publish ? 'published' : 'draft'} event(s), published ${published} earlier draft(s), updated ${counts.updated}, cancelled ${counts.cancelled}, removed ${counts.removed}, clutter removed ${clutterRemoved}`,
      imported,
      published,
      clutterRemoved,
      linkedToVenue,
      skipped,
      collapsed: runs.collapsed,
      overCap,
      ...counts,
      sources: sourceCounts,
    }),
  )
  return {
    imported,
    skipped,
    collapsed: runs.collapsed,
    overCap,
    ...counts,
    clutterRemoved,
    published,
    linkedToVenue,
    sources: sourceCounts,
    hostMissing: false,
  }
}
