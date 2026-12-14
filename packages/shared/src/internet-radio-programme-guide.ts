// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import {
  NOW_PLAYING_USER_AGENT,
  decodeHtmlEntities,
  parserForUrl,
} from './internet-radio-now-playing.js'

/** One upcoming programme from a station's own schedule feed. */
export interface ProgrammeAiring {
  title: string
  startsAt: string
  endsAt: string | null
  url: string | null
}

const GUIDE_LIMIT = 8
const HELSINKI = 'Europe/Helsinki'

function helsinkiOffsetMinutes(at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: HELSINKI,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(at)
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value)
  const local = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'))
  return Math.round((local - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000)
}

/** `2026-12-14 07:00:00` on a Helsinki wall clock, as an ISO instant. */
export function helsinkiWallClockToIso(value: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim())
  if (!match) return null
  const [, y, mo, d, h, mi, s] = match
  const asUtc = Date.UTC(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
    Number(s ?? 0),
  )
  let guess = asUtc - helsinkiOffsetMinutes(new Date(asUtc)) * 60_000
  guess = asUtc - helsinkiOffsetMinutes(new Date(guess)) * 60_000
  return new Date(guess).toISOString()
}

interface RadioHelsinkiGuideFeed {
  programs?: { next?: unknown } | null
}

/** `programs.next` of the feed the Radio Helsinki player polls: the next
 * shows with their Helsinki start and end times. */
export function parseRadioHelsinkiGuide(body: string, now: Date = new Date()): ProgrammeAiring[] {
  let feed: RadioHelsinkiGuideFeed
  try {
    feed = JSON.parse(body) as RadioHelsinkiGuideFeed
  } catch {
    return []
  }
  const next = feed?.programs?.next
  if (!Array.isArray(next)) return []
  const airings: ProgrammeAiring[] = []
  for (const item of next as Record<string, unknown>[]) {
    const rawTitle = typeof item?.program_title === 'string' ? item.program_title : ''
    const title = decodeHtmlEntities(rawTitle.replace(/­/g, '')).trim()
    const startsAt = typeof item?.begin === 'string' ? helsinkiWallClockToIso(item.begin) : null
    if (!title || !startsAt) continue
    const endsAt = typeof item.end === 'string' ? helsinkiWallClockToIso(item.end) : null
    if (new Date(endsAt ?? startsAt).getTime() <= now.getTime()) continue
    const url =
      typeof item.program_url === 'string' && item.program_url.startsWith('https://')
        ? item.program_url
        : null
    airings.push({ title, startsAt, endsAt, url })
  }
  return airings.sort((a, b) => a.startsAt.localeCompare(b.startsAt)).slice(0, GUIDE_LIMIT)
}

type GuideSource = {
  url: (now: number) => string
  parse: (body: string, now: Date) => ProgrammeAiring[]
}

const RADIO_HELSINKI_GUIDE: GuideSource = {
  url: (now) =>
    `https://www.radiohelsinki.fi/wp-content/djonline.js?dt=${Math.floor(now / 20_000) * 20_000}`,
  parse: parseRadioHelsinkiGuide,
}

const GUIDES_BY_HOST: Record<string, GuideSource> = {
  'www.radiohelsinki.fi': RADIO_HELSINKI_GUIDE,
  'radiohelsinki.fi': RADIO_HELSINKI_GUIDE,
}

/** Whether a station's programme page has a schedule feed Tahti can read
 * (and is not switched off with `NOW_PLAYING_DISABLED_HOSTS`). */
export function hasProgrammeGuide(programmingUrl: string): boolean {
  if (!parserForUrl(programmingUrl)) return false
  try {
    return Boolean(GUIDES_BY_HOST[new URL(programmingUrl).hostname])
  } catch {
    return false
  }
}

/** The station's next programmes, soonest first; empty when the feed
 * could not be read. */
export async function fetchProgrammeGuide(
  programmingUrl: string,
  fetchImpl: typeof fetch = fetch,
  now: Date = new Date(),
): Promise<ProgrammeAiring[]> {
  if (!hasProgrammeGuide(programmingUrl)) return []
  const source = GUIDES_BY_HOST[new URL(programmingUrl).hostname]!
  try {
    const res = await fetchImpl(source.url(now.getTime()), {
      headers: { 'User-Agent': NOW_PLAYING_USER_AGENT },
    })
    if (!res.ok) return []
    return source.parse(await res.text(), now)
  } catch {
    return []
  }
}
