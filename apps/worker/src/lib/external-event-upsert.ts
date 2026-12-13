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
  /** Ticket sale state from a ticket seller: ON_SALE, SOLD_OUT or NOT_YET. */
  ticketStatus?: string | null
  ticketSaleStartsAt?: Date | null
  /** Price text from the source (e.g. "22 €") when known. */
  priceText?: string | null
  /** Whether the source marks entry as free. */
  isFree?: boolean | null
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
  /** New listings that matched a show another source already listed and
   * only added their ticket state to it. */
  merged: number
}

function nightKey(title: string, at: Date): string {
  return `${title.toLowerCase().replace(/\s+/g, ' ').trim()}|${at.toISOString().slice(0, 10)}`
}

function bare(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

interface UpcomingRow {
  id: string
  title: string
  place: string
  startAt: Date
  ticketUrl: string | null
  externalSource: string | null
}

/** The same show listed by another source: same night and either the same
 * title, or the same place with one title containing the other ("Carbon
 * Based - The End" and "Carbon Based - The End, Lahti"). */
export function sameShow(
  row: Pick<UpcomingRow, 'title' | 'place' | 'startAt'>,
  fields: Pick<ExternalEventFields, 'title' | 'place' | 'startAt'>,
): boolean {
  if (nightKey(row.title, row.startAt) === nightKey(fields.title, fields.startAt)) return true
  if (row.startAt.toISOString().slice(0, 10) !== fields.startAt.toISOString().slice(0, 10)) {
    return false
  }
  const [a, b] = [bare(row.title), bare(fields.title)]
  const samePlace = bare(row.place) !== '' && bare(row.place) === bare(fields.place)
  return samePlace && a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a))
}

/**
 * Stores one outside calendar's upcoming events, hosted by the Tahti account
 * like the city listings. Rows imported earlier are refreshed (times, place,
 * image and tickets) or cancelled when the source cancels them; a new event
 * is skipped when the same show is already listed that night from any
 * source; a ticket seller's listing then adds its ticket state (and link,
 * when missing) to that show instead.
 */
export async function upsertExternalEvents(
  prisma: PrismaClient,
  hostId: string,
  source: string,
  events: ExternalEvent[],
  now: Date,
): Promise<ExternalUpsertResult> {
  const result: ExternalUpsertResult = {
    imported: 0,
    updated: 0,
    cancelled: 0,
    skipped: 0,
    merged: 0,
  }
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
    select: {
      id: true,
      title: true,
      place: true,
      startAt: true,
      ticketUrl: true,
      externalSource: true,
    },
  })
  const listed: UpcomingRow[] = [...upcoming]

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
          ...(fields.ticketStatus === undefined
            ? {}
            : {
                ticketStatus: fields.ticketStatus,
                ticketSaleStartsAt: fields.ticketSaleStartsAt ?? null,
              }),
          ...(fields.priceText === undefined ? {} : { priceText: fields.priceText }),
          ...(fields.isFree === undefined ? {} : { isFree: fields.isFree }),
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
    const twin = listed.find((other) => sameShow(other, fields))
    if (twin) {
      if (
        twin.externalSource &&
        twin.externalSource !== source &&
        fields.ticketStatus !== undefined
      ) {
        await prisma.artistEvent.update({
          where: { id: twin.id },
          data: {
            ticketStatus: fields.ticketStatus,
            ticketSaleStartsAt: fields.ticketSaleStartsAt ?? null,
            ...(twin.ticketUrl ? {} : { ticketUrl: fields.ticketUrl }),
            ...(fields.priceText === undefined ? {} : { priceText: fields.priceText }),
            ...(fields.isFree === undefined ? {} : { isFree: fields.isFree }),
          },
        })
        result.merged++
      } else {
        result.skipped++
      }
      continue
    }
    const created = await prisma.artistEvent.create({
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
    listed.push({
      id: created.id,
      title: fields.title,
      place: fields.place,
      startAt: fields.startAt,
      ticketUrl: fields.ticketUrl,
      externalSource: source,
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
