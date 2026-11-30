// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { fetchText, plainExcerpt } from '../lib/music-feeds.js'

export const HELSINKI_EVENTS_SOURCE = 'linkedevents-helsinki'
/** YSO concept "musiikki" (music) in the Linked Events vocabulary. */
const MUSIC_KEYWORD = 'yso:p1808'
const API_URL = 'https://api.hel.fi/linkedevents/v1/event/'
export const EVENTS_WINDOW_DAYS = 60
export const EVENTS_PER_RUN = 100
const MAX_PAGES = 10
const REFRESH_LOOKUPS_PER_RUN = 50
const FETCH_ATTEMPTS = 3
const FETCH_BACKOFF_MS = 1500
const HOST_USERNAME = 'tahti'
const ATTRIBUTION = 'Lähde: Helsingin kaupungin tapahtumarajapinta (Linked Events), CC BY 4.0.'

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
  images?: Array<{ url?: string | null }>
  location?: {
    name?: Localized
    address_locality?: Localized
  } | null
}

function pick(value: Localized | undefined): string {
  return (value?.fi || value?.en || value?.sv || '').trim()
}

export interface ImportedEventFields {
  title: string
  description: string
  place: string
  location: string
  eventUrl: string
  imageUrl: string | null
  startAt: Date
  endAt: Date | null
}

/** Event fields for one Linked Events entry, or null when it should not be
 * imported (umbrella series, cancelled, no title, place or start time). */
export function toImportedEvent(event: LinkedEvent): ImportedEventFields | null {
  if (event.super_event_type) return null
  if (event.event_status && event.event_status !== 'EventScheduled') return null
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
    location: pick(event.location?.address_locality) || 'Helsinki',
    eventUrl:
      pick(event.info_url) || `https://tapahtumat.hel.fi/fi/events/${encodeURIComponent(event.id)}`,
    imageUrl: event.images?.find((image) => image.url)?.url ?? null,
    startAt,
    endAt: endAt && !Number.isNaN(endAt.getTime()) ? endAt : null,
  }
}

export interface ImportHelsinkiEventsResult {
  imported: number
  skipped: number
  updated: number
  cancelled: number
  removed: number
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
  externalId: string | null
  status: 'DRAFT' | 'PUBLISHED' | 'CANCELLED'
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
  const fields = toImportedEvent(upstream)
  if (!fields || fields.startAt < now) return 'unchanged'
  if (
    sameInstant(fields.startAt, row.startAt) &&
    sameInstant(fields.endAt, row.endAt) &&
    fields.place === row.place &&
    fields.location === row.location
  ) {
    return 'unchanged'
  }
  await prisma.artistEvent.update({
    where: { id: row.id },
    data: {
      startAt: fields.startAt,
      endAt: fields.endAt,
      place: fields.place,
      location: fields.location,
    },
  })
  return 'updated'
}

/**
 * Imports upcoming Helsinki music events from the city's open Linked Events
 * API as DRAFT events hosted by the Tahti account, for the board to publish
 * the ones worth showing. (externalSource, externalId) prevents duplicates.
 */
export async function processImportHelsinkiMusicEventsJob(
  prisma: PrismaClient,
  now: Date = new Date(),
  fetchJson: FetchJson = fetchJsonWithRetry,
): Promise<ImportHelsinkiEventsResult> {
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
    return { imported: 0, skipped: 0, updated: 0, cancelled: 0, removed: 0, hostMissing: true }
  }

  const perRun = eventsPerRun()
  const end = new Date(now.getTime() + EVENTS_WINDOW_DAYS * 24 * 60 * 60 * 1000)
  const params = new URLSearchParams({
    keyword: MUSIC_KEYWORD,
    start: now.toISOString().slice(0, 10),
    end: end.toISOString().slice(0, 10),
    sort: 'start_time',
    page_size: String(Math.min(100, perRun)),
    include: 'location',
    // Recurring and umbrella "series" parents are not concerts themselves.
    super_event_type: 'none',
  })
  // `start` matches anything still running, so long-running items that began
  // earlier fill the first pages; page on until enough upcoming events remain.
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

  const rows = (await prisma.artistEvent.findMany({
    where: {
      externalSource: HELSINKI_EVENTS_SOURCE,
      OR: [
        { externalId: { in: events.map((event) => event.id) } },
        { startAt: { gte: now }, status: { in: ['DRAFT', 'PUBLISHED'] } },
      ],
    },
    select: {
      id: true,
      externalId: true,
      status: true,
      startAt: true,
      endAt: true,
      place: true,
      location: true,
    },
  })) as KnownRow[]
  const seen = new Set(rows.map((row) => row.externalId))

  let imported = 0
  let skipped = 0
  for (const event of events) {
    const fields = toImportedEvent(event)
    if (!fields || seen.has(event.id) || fields.startAt < now) {
      skipped++
      continue
    }
    await prisma.artistEvent.create({
      data: {
        ...fields,
        userId: host.id,
        timezone: 'Europe/Helsinki',
        status: 'DRAFT',
        externalSource: HELSINKI_EVENTS_SOURCE,
        externalId: event.id,
      },
    })
    imported++
  }

  const counts = { updated: 0, cancelled: 0, removed: 0 }
  if (events.length > 0) {
    const byId = new Map(events.map((event) => [event.id, event]))
    const lastStart = new Date(events[events.length - 1]!.start_time!)
    const partial = url !== null || events.length >= perRun
    let lookups = 0
    for (const row of rows) {
      if (!row.externalId || row.startAt < now) continue
      let upstream: (LinkedEvent & { deleted?: boolean }) | null | undefined = byId.get(
        row.externalId,
      )
      if (!upstream) {
        if ((partial && row.startAt > lastStart) || lookups >= REFRESH_LOOKUPS_PER_RUN) continue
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
      const outcome = await refreshKnownRow(prisma, row, upstream, now)
      if (outcome !== 'unchanged') counts[outcome]++
    }
  }

  console.log(
    JSON.stringify({
      component: 'import-helsinki-music-events',
      msg: `imported ${imported} draft event(s), updated ${counts.updated}, cancelled ${counts.cancelled}, removed ${counts.removed}`,
      imported,
      skipped,
      ...counts,
    }),
  )
  return { imported, skipped, ...counts, hostMissing: false }
}
