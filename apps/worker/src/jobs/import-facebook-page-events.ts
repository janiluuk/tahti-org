// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { plainExcerpt } from '../lib/music-feeds.js'
import {
  tahtiHostId,
  upsertExternalEvents,
  type ExternalEventFields,
} from '../lib/external-event-upsert.js'

export const FACEBOOK_EVENTS_SOURCE = 'facebook'
const GRAPH_BASE = 'https://graph.facebook.com/v21.0'
const FIELDS =
  'id,name,description,start_time,end_time,is_canceled,ticket_uri,cover{source},place{name,location{city,street}}'
const MAX_PER_PAGE = 100

export interface FacebookPageSource {
  pageId: string
  label: string
  /** Page access token for this Page; empty uses the job's shared token. */
  token?: string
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

/** Per-Page tokens from `FACEBOOK_PAGE_TOKENS` ("pageId=token", comma
 * separated). */
function pageTokens(raw: string | undefined): Map<string, string> {
  return new Map(
    (raw ?? '')
      .split(',')
      .map((entry) => entry.trim().split('='))
      .filter(
        (parts): parts is [string, string] => parts.length === 2 && Boolean(parts[0] && parts[1]),
      )
      .map(([pageId, token]) => [pageId.trim(), token.trim()]),
  )
}

/** Pages to read from `FACEBOOK_EVENT_PAGES` ("pageId" or "pageId:Label",
 * comma separated), each with its token from `FACEBOOK_PAGE_TOKENS` or the
 * shared `FACEBOOK_GRAPH_TOKEN`; a Page with neither is left out. */
export function facebookPageSources(env: NodeJS.ProcessEnv = process.env): FacebookPageSource[] {
  const shared = env.FACEBOOK_GRAPH_TOKEN?.trim() ?? ''
  const tokens = pageTokens(env.FACEBOOK_PAGE_TOKENS)
  return (env.FACEBOOK_EVENT_PAGES ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [pageId, ...rest] = entry.split(':')
      const id = pageId!.trim()
      return { pageId: id, label: rest.join(':').trim() || id, token: tokens.get(id) ?? shared }
    })
    .filter((source) => /^[\w.-]+$/.test(source.pageId) && source.token)
}

export function facebookEventPageUrl(id: string): string {
  return `https://www.facebook.com/events/${encodeURIComponent(id)}/`
}

export type FacebookEventFields = ExternalEventFields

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
  const hostId = await tahtiHostId(prisma)
  if (!hostId) return result

  const fetched: Array<{ event: FacebookGraphEvent; source: FacebookPageSource }> = []
  for (const source of sources) {
    const url = `${GRAPH_BASE}/${encodeURIComponent(source.pageId)}/events?time_filter=upcoming&limit=${MAX_PER_PAGE}&fields=${encodeURIComponent(FIELDS)}&access_token=${encodeURIComponent(source.token || token)}`
    try {
      const json = (await fetchJson(url)) as { data?: FacebookGraphEvent[] }
      for (const event of json.data ?? []) fetched.push({ event, source })
    } catch {
      result.failedPages.push(source.pageId)
    }
  }

  const stored = await upsertExternalEvents(
    prisma,
    hostId,
    FACEBOOK_EVENTS_SOURCE,
    fetched.map(({ event, source }) => ({
      id: event.id,
      cancelled: event.is_canceled === true,
      fields: toFacebookEvent(event, source),
    })),
    now,
  )
  Object.assign(result, stored)

  console.log(
    JSON.stringify({
      component: 'import-facebook-page-events',
      msg: `imported ${result.imported}, updated ${result.updated}, cancelled ${result.cancelled}, skipped ${result.skipped}`,
      ...result,
    }),
  )
  return result
}
