// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { plainExcerpt } from '../lib/music-feeds.js'

export const FACEBOOK_EVENTS_SOURCE = 'facebook'
const GRAPH_BASE = 'https://graph.facebook.com/v21.0'
const HOST_USERNAME = 'tahti'
const FIELDS =
  'id,name,description,start_time,end_time,is_canceled,ticket_uri,cover{source},place{name,location{city,street}}'
const MAX_PER_PAGE = 100

export interface FacebookPageSource {
  pageId: string
  label: string
}

export interface FacebookGraphEvent {
  id: string
  name?: string
  description?: string
  start_time?: string
  end_time?: string
  is_canceled?: boolean
  ticket_uri?: string
  cover?: { source?: string }
  place?: { name?: string; location?: { city?: string; street?: string } }
}

export interface FacebookImportResult {
  configured: boolean
  imported: number
  updated: number
  cancelled: number
  skipped: number
  failedPages: string[]
}

/** Pages to read from `FACEBOOK_EVENT_PAGES` ("pageId" or "pageId:Label",
 * comma separated); empty when the list or `FACEBOOK_GRAPH_TOKEN` is unset. */
export function facebookPageSources(env: NodeJS.ProcessEnv = process.env): FacebookPageSource[] {
  if (!env.FACEBOOK_GRAPH_TOKEN?.trim()) return []
  return (env.FACEBOOK_EVENT_PAGES ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [pageId, ...rest] = entry.split(':')
      return { pageId: pageId!.trim(), label: rest.join(':').trim() || pageId!.trim() }
    })
    .filter((source) => /^[\w.-]+$/.test(source.pageId))
}

export function facebookEventPageUrl(id: string): string {
  return `https://www.facebook.com/events/${encodeURIComponent(id)}/`
}

export interface FacebookEventFields {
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

/** Tahti listing fields for one Facebook event, or null when it has no
 * title, place or valid start time. */
export function toFacebookEvent(
  event: FacebookGraphEvent,
  source: FacebookPageSource,
): FacebookEventFields | null {
  const title = event.name?.trim()
  const place = event.place?.name?.trim()
  if (!title || !place || !event.start_time) return null
  const startAt = new Date(event.start_time)
  if (Number.isNaN(startAt.getTime())) return null
  const endAt = event.end_time ? new Date(event.end_time) : null
  const summary = plainExcerpt(event.description ?? '', 600)
  return {
    title: title.slice(0, 200),
    description: [summary, `Facebook: ${source.label}`].filter(Boolean).join('\n\n'),
    place: place.slice(0, 200),
    location: event.place?.location?.city?.trim() || 'Suomi',
    eventUrl: facebookEventPageUrl(event.id),
    ticketUrl: event.ticket_uri?.startsWith('http') ? event.ticket_uri : null,
    imageUrl: event.cover?.source?.startsWith('https://') ? event.cover.source : null,
    startAt,
    endAt: endAt && !Number.isNaN(endAt.getTime()) ? endAt : null,
  }
}

type FetchJson = (url: string) => Promise<unknown>

async function defaultFetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: { Accept: 'application/json' } })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

function nightKey(title: string, at: Date): string {
  return `${title.toLowerCase().replace(/\s+/g, ' ').trim()}|${at.toISOString().slice(0, 10)}`
}

/**
 * Imports upcoming events from the Facebook Pages in `FACEBOOK_EVENT_PAGES`
 * through the Graph API (a Page token from someone who manages them), hosted
 * by the Tahti account like the city listings. Each run also refreshes the
 * rows it imported earlier: Facebook cover URLs expire, so the stored image
 * is replaced daily, and an event cancelled on Facebook is cancelled here.
 * A show already listed from another source on the same night is skipped.
 */
export async function processImportFacebookPageEventsJob(
  prisma: PrismaClient,
  now: Date = new Date(),
  fetchJson: FetchJson = defaultFetchJson,
  sources: FacebookPageSource[] = facebookPageSources(),
  token: string = process.env.FACEBOOK_GRAPH_TOKEN ?? '',
): Promise<FacebookImportResult> {
  const result: FacebookImportResult = {
    configured: sources.length > 0,
    imported: 0,
    updated: 0,
    cancelled: 0,
    skipped: 0,
    failedPages: [],
  }
  if (sources.length === 0) return result
  const host = await prisma.user.findUnique({
    where: { username: HOST_USERNAME },
    select: { id: true },
  })
  if (!host) return result

  const fetched: Array<{ event: FacebookGraphEvent; source: FacebookPageSource }> = []
  for (const source of sources) {
    const url = `${GRAPH_BASE}/${encodeURIComponent(source.pageId)}/events?time_filter=upcoming&limit=${MAX_PER_PAGE}&fields=${encodeURIComponent(FIELDS)}&access_token=${encodeURIComponent(token)}`
    try {
      const json = (await fetchJson(url)) as { data?: FacebookGraphEvent[] }
      for (const event of json.data ?? []) fetched.push({ event, source })
    } catch {
      result.failedPages.push(source.pageId)
    }
  }

  const ids = fetched.map(({ event }) => event.id)
  const known = await prisma.artistEvent.findMany({
    where: { externalSource: FACEBOOK_EVENTS_SOURCE, externalId: { in: ids } },
    select: { id: true, externalId: true, status: true },
  })
  const knownById = new Map(known.map((row) => [row.externalId, row]))
  const upcoming = await prisma.artistEvent.findMany({
    where: {
      startAt: { gte: new Date(now.getTime() - 24 * 3600_000) },
      status: { in: ['DRAFT', 'PUBLISHED'] },
    },
    select: { title: true, startAt: true },
  })
  const nights = new Set(upcoming.map((row) => nightKey(row.title, row.startAt)))

  for (const { event, source } of fetched) {
    const fields = toFacebookEvent(event, source)
    const row = knownById.get(event.id)
    if (row) {
      if (event.is_canceled) {
        if (row.status !== 'CANCELLED') {
          await prisma.artistEvent.update({ where: { id: row.id }, data: { status: 'CANCELLED' } })
          result.cancelled++
        }
        continue
      }
      if (!fields || row.status === 'CANCELLED') continue
      await prisma.artistEvent.update({
        where: { id: row.id },
        data: {
          title: fields.title,
          startAt: fields.startAt,
          endAt: fields.endAt,
          place: fields.place,
          location: fields.location,
          ticketUrl: fields.ticketUrl,
          imageUrl: fields.imageUrl,
        },
      })
      result.updated++
      continue
    }
    if (!fields || event.is_canceled || fields.startAt < now) {
      result.skipped++
      continue
    }
    const key = nightKey(fields.title, fields.startAt)
    if (nights.has(key)) {
      result.skipped++
      continue
    }
    nights.add(key)
    await prisma.artistEvent.create({
      data: {
        ...fields,
        userId: host.id,
        timezone: 'Europe/Helsinki',
        status: 'PUBLISHED',
        publishedAt: now,
        externalSource: FACEBOOK_EVENTS_SOURCE,
        externalId: event.id,
      },
    })
    result.imported++
  }

  console.log(
    JSON.stringify({
      component: 'import-facebook-page-events',
      msg: `imported ${result.imported}, updated ${result.updated}, cancelled ${result.cancelled}, skipped ${result.skipped}`,
      ...result,
    }),
  )
  return result
}
