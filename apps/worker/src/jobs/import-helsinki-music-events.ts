// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { fetchText, plainExcerpt } from '../lib/music-feeds.js'

const SOURCE_PREFIX = 'linkedevents-'
export const HELSINKI_EVENTS_SOURCE = `${SOURCE_PREFIX}helsinki`
/** YSO concept "musiikki" (music) in the Linked Events vocabulary. */
const MUSIC_KEYWORD = 'yso:p1808'
/** Municipalities the city's Linked Events API covers through its `division` filter. */
export const DEFAULT_DIVISIONS = ['helsinki', 'espoo', 'vantaa']
const API_URL = 'https://api.hel.fi/linkedevents/v1/event/'
export const EVENTS_WINDOW_DAYS = 60
export const EVENTS_PER_RUN = 100
const MAX_PAGES = 10
const REFRESH_LOOKUPS_PER_RUN = 50
const FETCH_ATTEMPTS = 3
const FETCH_BACKOFF_MS = 1500
const HOST_USERNAME = 'tahti'
const ATTRIBUTION = 'Lähde: Helsingin kaupungin tapahtumarajapinta (Linked Events), CC BY 4.0.'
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
  offers?: Array<{ info_url?: Localized }> | null
  images?: Array<{ url?: string | null }>
  location?: {
    name?: Localized
    address_locality?: Localized
  } | null
}

function pick(value: Localized | undefined): string {
  return (value?.fi || value?.en || value?.sv || '').trim()
}

export interface LinkedEventsSource {
  /** Stored as ArtistEvent.externalSource. */
  tag: string
  division: string
  keywords: string[]
  /** Location when an event has no address locality. */
  locality: string
}

function envList(value: string | undefined, fallback: string[]): string[] {
  const items = (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  return items.length > 0 ? items : fallback
}

/** One source per municipality in `LINKED_EVENTS_DIVISIONS`, each queried with
 * the `LINKED_EVENTS_KEYWORDS` (any of them matches). */
export function linkedEventsSources(env: NodeJS.ProcessEnv = process.env): LinkedEventsSource[] {
  const keywords = envList(env.LINKED_EVENTS_KEYWORDS, [MUSIC_KEYWORD])
  const divisions = envList(env.LINKED_EVENTS_DIVISIONS, DEFAULT_DIVISIONS)
    .map((division) => division.toLowerCase())
    .filter((division) => /^[a-z_-]+$/.test(division))
  return [...new Set(divisions)].map((division) => ({
    tag: `${SOURCE_PREFIX}${division}`,
    division,
    keywords,
    locality: division.charAt(0).toUpperCase() + division.slice(1),
  }))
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
}

/** Event fields for one Linked Events entry, or null when it should not be
 * imported (umbrella series, cancelled or postponed, no title, place or start
 * time). */
export function toImportedEvent(
  event: LinkedEvent,
  fallbackLocality = 'Helsinki',
): ImportedEventFields | null {
  if (event.super_event_type) return null
  if (event.event_status && !LIVE_STATUSES.has(event.event_status)) return null
  const title = pick(event.name)
  const place = pick(event.location?.name)
  if (!title || !place || !event.start_time) return null
  const startAt = new Date(event.start_time)
  if (Number.isNaN(startAt.getTime())) return null
  const endAt = event.end_time ? new Date(event.end_time) : null
  const summary = plainExcerpt(pick(event.short_description), 400)
  return {
    title: title.slice(0, 200),
    description: [summary, ATTRIBUTION].filter(Boolean).join('\n\n'),
    place: place.slice(0, 200),
    location: pick(event.location?.address_locality) || fallbackLocality,
    eventUrl:
      pick(event.info_url) || `https://tapahtumat.hel.fi/fi/events/${encodeURIComponent(event.id)}`,
    ticketUrl: (event.offers ?? []).map((offer) => pick(offer.info_url)).find(Boolean) ?? null,
    imageUrl: event.images?.find((image) => image.url)?.url ?? null,
    startAt,
    endAt: endAt && !Number.isNaN(endAt.getTime()) ? endAt : null,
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
  fallbackLocality: string,
): Promise<'updated' | 'cancelled' | 'removed' | 'unchanged'> {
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
  const fields = toImportedEvent(upstream, fallbackLocality)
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
    fields.location === row.location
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

function runKey(title: string, place: string | null): string {
  return `${title.trim().toLowerCase()}\u0000${(place ?? '').trim().toLowerCase()}`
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
    division: source.division,
    start: now.toISOString().slice(0, 10),
    end: end.toISOString().slice(0, 10),
    sort: 'start_time',
    page_size: String(Math.min(100, perRun)),
    include: 'location',
    // Recurring and umbrella "series" parents are not concerts themselves.
    super_event_type: 'none',
  })
  const events: LinkedEvent[] = []
  let url: string | null = `${API_URL}?${params}`
  for (let page = 0; url && page < MAX_PAGES && events.length < perRun; page++) {
    const json = (await fetchJson(url)) as {
      data?: LinkedEvent[]
      meta?: { next?: string | null }
    }
    for (const event of json.data ?? []) {
      if (event.start_time && new Date(event.start_time) >= now) events.push(event)
    }
    const next = json.meta?.next ?? null
    url = next && next.startsWith(API_URL) ? next : null
  }
  return { source, events, partial: url !== null || events.length >= perRun }
}

/**
 * Imports upcoming music events in the configured municipalities from the
 * city's open Linked Events API as DRAFT events hosted by the Tahti account,
 * for the board to publish the ones worth showing. Every source shares one
 * per-run cap, filled best-ranked first. (externalSource, externalId) prevents
 * duplicates; an event already imported under another source is not imported
 * again.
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
    },
  })) as KnownRow[]
  const seen = new Set(rows.map((row) => row.externalId))

  let skipped = 0
  const candidates: Candidate[] = []
  for (const { source, events } of fetches) {
    for (const event of events) {
      const fields = toImportedEvent(event, source.locality)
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
  for (const row of rows) {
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
          `${API_URL}${encodeURIComponent(row.externalId)}/?include=location`,
        )) as LinkedEvent & { deleted?: boolean }
      } catch (error) {
        if (error instanceof Error && error.message === 'HTTP 404') upstream = null
        else continue
      }
    }
    const outcome = await refreshKnownRow(prisma, row, upstream, now, covered.source.locality)
    if (outcome !== 'unchanged') counts[outcome]++
    if (outcome === 'cancelled' || outcome === 'removed') closed.add(row.id)
  }

  const runs = collapseMultiNightRuns(
    candidates,
    rows.filter((row) => row.status !== 'CANCELLED' && !closed.has(row.id)),
  )
  for (const [id, endAt] of runs.extendedRows) {
    await prisma.artistEvent.update({ where: { id }, data: { endAt } })
  }
  const ranked = rankCandidates(runs.kept)
  const chosen = ranked.slice(0, perRun)
  for (const candidate of chosen) {
    await prisma.artistEvent.create({
      data: {
        ...candidate.fields,
        userId: host.id,
        timezone: 'Europe/Helsinki',
        status: 'DRAFT',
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
      msg: `imported ${imported} draft event(s), updated ${counts.updated}, cancelled ${counts.cancelled}, removed ${counts.removed}`,
      imported,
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
    sources: sourceCounts,
    hostMissing: false,
  }
}
