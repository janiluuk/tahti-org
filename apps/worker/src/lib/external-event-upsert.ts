// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { linkLineupToArtists, type PrismaClient } from '@tahti/db'

export interface ExternalEventFields {
  title: string
  description: string
  place: string
  location: string
  eventUrl: string
  ticketUrl: string | null
  imageUrl: string | null
  startAt: Date
  endAt: Date | null
  latitude?: number | null
  longitude?: number | null
  /** Performer names (and links) from the source, matched to Tahti artists on save. */
  lineup?: Array<{ name: string; url?: string | null }>
}

export interface ExternalEvent {
  id: string
  cancelled?: boolean
  fields: ExternalEventFields | null
}

export interface ExternalUpsertResult {
  imported: number
  updated: number
  cancelled: number
  skipped: number
}

function nightKey(title: string, at: Date): string {
  return `${title.toLowerCase().replace(/\s+/g, ' ').trim()}|${at.toISOString().slice(0, 10)}`
}

/**
 * Stores one outside calendar's upcoming events, hosted by the Tahti account
 * like the city listings. Rows imported earlier are refreshed (times, place,
 * image and tickets) or cancelled when the source cancels them; a new event
 * is skipped when a show with the same title is already listed that night
 * from any source.
 */
export async function upsertExternalEvents(
  prisma: PrismaClient,
  hostId: string,
  source: string,
  events: ExternalEvent[],
  now: Date,
): Promise<ExternalUpsertResult> {
  const result: ExternalUpsertResult = { imported: 0, updated: 0, cancelled: 0, skipped: 0 }
  const known = await prisma.artistEvent.findMany({
    where: { externalSource: source, externalId: { in: events.map((event) => event.id) } },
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

  for (const { id, cancelled, fields: incoming } of events) {
    const row = knownById.get(id)
    const fields = incoming && {
      ...incoming,
      lineup: incoming.lineup?.length
        ? await linkLineupToArtists(prisma, incoming.lineup)
        : undefined,
    }
    if (row) {
      if (cancelled) {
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
          ...(fields.lineup ? { lineup: fields.lineup } : {}),
          ...(fields.latitude == null
            ? {}
            : { latitude: fields.latitude, longitude: fields.longitude }),
        },
      })
      result.updated++
      continue
    }
    if (!fields || cancelled || fields.startAt < now) {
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
        userId: hostId,
        timezone: 'Europe/Helsinki',
        status: 'PUBLISHED',
        publishedAt: now,
        externalSource: source,
        externalId: id,
      },
    })
    result.imported++
  }
  return result
}

export async function tahtiHostId(prisma: PrismaClient): Promise<string | null> {
  const host = await prisma.user.findUnique({ where: { username: 'tahti' }, select: { id: true } })
  return host?.id ?? null
}

export type FetchText = (url: string) => Promise<string>

export const IMPORT_USER_AGENT = 'TahtiEventsBot/1.0 (+https://tahti.live)'

export async function defaultFetchText(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { 'User-Agent': IMPORT_USER_AGENT, Accept: 'text/html,application/json' },
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.text()
}
