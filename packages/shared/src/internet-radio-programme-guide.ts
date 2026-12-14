// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import {
  NOW_PLAYING_USER_AGENT,
  envValue,
  bauerStationCode,
  decodeHtmlEntities,
  nelonenSchedule,
  parserForUrl,
} from './internet-radio-now-playing.js'

/** One upcoming programme from a station's own schedule feed. */
export interface ProgrammeAiring {
  title: string
  startsAt: string
  endsAt: string | null
  url: string | null
}

/** Kept past the 8 the API shows, so a guide cached for half an hour still
 * has enough upcoming shows once the earliest have ended. */
const GUIDE_LIMIT = 16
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

interface BauerScheduleEpisode {
  episodeid?: unknown
  start?: unknown
  title?: unknown
  duration?: unknown
}

/** Planet Radio's day-keyed schedule for a Bauer station (NRJ, Radio Nova),
 * the one rayo.fi's schedule page shows. Placeholder episodes (`episodeid`
 * 0, "Non stop music") fill days the station has not scheduled. */
export function parseBauerSchedule(body: string, now: Date = new Date()): ProgrammeAiring[] {
  let days: Record<string, unknown>
  try {
    days = JSON.parse(body) as Record<string, unknown>
  } catch {
    return []
  }
  if (!days || typeof days !== 'object' || Array.isArray(days)) return []
  const airings: ProgrammeAiring[] = []
  for (const episodes of Object.values(days)) {
    if (!Array.isArray(episodes)) continue
    for (const episode of episodes as BauerScheduleEpisode[]) {
      if (!episode || typeof episode !== 'object' || !episode.episodeid) continue
      const title =
        typeof episode.title === 'string' ? decodeHtmlEntities(episode.title).trim() : ''
      const start =
        typeof episode.start === 'string' && /[+-]\d{2}:\d{2}$|Z$/.test(episode.start)
          ? new Date(episode.start)
          : null
      if (!title || !start || Number.isNaN(start.getTime())) continue
      const duration = typeof episode.duration === 'number' ? episode.duration : 0
      const endsAt = duration > 0 ? new Date(start.getTime() + duration * 1000) : null
      if ((endsAt ?? start).getTime() <= now.getTime()) continue
      airings.push({
        title,
        startsAt: start.toISOString(),
        endsAt: endsAt?.toISOString() ?? null,
        url: null,
      })
    }
  }
  const byStart = new Map<string, ProgrammeAiring>()
  for (const airing of airings) {
    if (!byStart.has(airing.startsAt)) byStart.set(airing.startsAt, airing)
  }
  return [...byStart.values()]
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
    .slice(0, GUIDE_LIMIT)
}

/** The `schedule` Supla's radio page renders (Radio Rock, Radio Suomipop):
 * today's shows with UTC start and end. The page sometimes lists one slot
 * twice; the first wins. */
export function parseNelonenGuide(html: string, now: Date = new Date()): ProgrammeAiring[] {
  const byStart = new Map<string, ProgrammeAiring>()
  for (const entry of nelonenSchedule(html)) {
    const title = typeof entry?.title === 'string' ? decodeHtmlEntities(entry.title).trim() : ''
    const start = typeof entry?.start_time === 'string' ? new Date(entry.start_time) : null
    if (!title || !start || Number.isNaN(start.getTime())) continue
    const end = typeof entry.end_time === 'string' ? new Date(entry.end_time) : null
    const endsAt = end && !Number.isNaN(end.getTime()) ? end : null
    if ((endsAt ?? start).getTime() <= now.getTime()) continue
    const startsAt = start.toISOString()
    if (byStart.has(startsAt)) continue
    byStart.set(startsAt, { title, startsAt, endsAt: endsAt?.toISOString() ?? null, url: null })
  }
  return [...byStart.values()]
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
    .slice(0, GUIDE_LIMIT)
}

function helsinkiDate(at: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: HELSINKI,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at)
}

const TELETEXT_DAY =
  /(?:Maanantai|Tiistai|Keskiviikko|Torstai|Perjantai|Lauantai|Sunnuntai)\s+(\d{1,2})\.(\d{1,2})\./
const TELETEXT_ENTRY = /^\s?(\d{2})\.(\d{2})\s+(\S.*)$/
const TELETEXT_CONTINUATION = /^\s{5,}(\S.*)$/

interface TeletextLine {
  Text?: unknown
}

interface TeletextFeed {
  teletext?: {
    page?: {
      subpage?: { content?: { type?: unknown; line?: TeletextLine[] }[] }[]
    }
  }
}

function teletextLines(feed: TeletextFeed): string[] {
  const lines: string[] = []
  for (const subpage of feed.teletext?.page?.subpage ?? []) {
    const text = subpage.content?.find((content) => content.type === 'text')
    for (const line of text?.line ?? []) {
      if (typeof line.Text === 'string') lines.push(line.Text.replace(/\s+$/, ''))
    }
  }
  return lines
}

function teletextYear(day: number, month: number, now: Date): number {
  const [year, nowMonth] = helsinkiDate(now).split('-').map(Number) as [number, number]
  if (month < nowMonth - 6) return year + 1
  if (month > nowMonth + 6) return year - 1
  return year
}

/** A Yle station's schedule page on Teksti-TV (339-342): day headings
 * ("Tiistai 15.12."), then `HH.MM Title` rows whose long titles wrap onto
 * indented lines. A show ends when the next one starts. */
export function parseYleTeletextGuide(body: string, now: Date = new Date()): ProgrammeAiring[] {
  let feed: TeletextFeed
  try {
    feed = JSON.parse(body) as TeletextFeed
  } catch {
    return []
  }
  const rows: { start: string; title: string }[] = []
  let date: string | null = null
  for (const line of teletextLines(feed)) {
    const day = TELETEXT_DAY.exec(line)
    if (day) {
      const d = Number(day[1])
      const m = Number(day[2])
      date = `${teletextYear(d, m, now)}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
      continue
    }
    const entry = TELETEXT_ENTRY.exec(line)
    if (entry && date) {
      const start = helsinkiWallClockToIso(`${date} ${entry[1]}:${entry[2]}`)
      if (start) rows.push({ start, title: entry[3]!.trim() })
      continue
    }
    const more = TELETEXT_CONTINUATION.exec(line)
    const last = rows[rows.length - 1]
    if (more && last && !/^Lisätietoja\b/.test(more[1]!)) {
      last.title = last.title.endsWith('-')
        ? `${last.title}${more[1]!.trim()}`
        : `${last.title} ${more[1]!.trim()}`
    }
  }
  const byStart = new Map<string, { start: string; title: string }>()
  for (const row of rows) {
    if (!byStart.has(row.start)) byStart.set(row.start, row)
  }
  const sorted = [...byStart.values()].sort((a, b) => a.start.localeCompare(b.start))
  return sorted
    .map((row, index) => ({
      title: row.title.replace(/\s*>\d{3}$/, ''),
      startsAt: row.start,
      endsAt: sorted[index + 1]?.start ?? null,
      url: null,
    }))
    .filter((airing) => (airing.endsAt ?? airing.startsAt) > now.toISOString())
    .slice(0, GUIDE_LIMIT)
}

type GuideSource = {
  url: (now: number, pageUrl: URL) => string | null
  parse: (body: string, now: Date) => ProgrammeAiring[]
}

const BAUER_GUIDE: GuideSource = {
  url: (now, pageUrl) => {
    const code = bauerStationCode(pageUrl)
    if (!code) return null
    const from = helsinkiDate(new Date(now))
    const to = helsinkiDate(new Date(now + 2 * 86_400_000))
    return `https://listenapi.planetradio.co.uk/api9.2/schedule/${code}/${from}/${to}`
  },
  parse: parseBauerSchedule,
}

const NELONEN_GUIDE: GuideSource = {
  url: (_now, pageUrl) => pageUrl.toString(),
  parse: parseNelonenGuide,
}

const RADIO_HELSINKI_GUIDE: GuideSource = {
  url: (now) =>
    `https://www.radiohelsinki.fi/wp-content/djonline.js?dt=${Math.floor(now / 20_000) * 20_000}`,
  parse: parseRadioHelsinkiGuide,
}

const YLE_TELETEXT_PAGES: Record<string, number> = {
  'areena.yle.fi/audio/ohjelmat/yle-x': 341,
  'areena.yle.fi/podcastit/ohjelmat/yle-x': 341,
  'areena.yle.fi/podcastit/ohjelmat/57-japrnp7w2': 341,
  'yle.fi/ylex': 341,
  'areena.yle.fi/audio/ohjelmat/yle-radio-1': 340,
  'yle.fi/radio1': 340,
  'areena.yle.fi/audio/ohjelmat/yle-radio-suomi': 342,
  'yle.fi/radiosuomi': 342,
  'areena.yle.fi/audio/ohjelmat/yle-klassinen': 339,
}

const YLE_TELETEXT_GUIDE: GuideSource = {
  url: (_now, pageUrl) => {
    const appId = envValue('YLE_AREENA_APP_ID')
    const appKey = envValue('YLE_AREENA_APP_KEY')
    const page =
      YLE_TELETEXT_PAGES[
        `${pageUrl.hostname.replace(/^www\./, '')}${pageUrl.pathname}`
          .replace(/\/+$/, '')
          .toLowerCase()
      ]
    if (!appId || !appKey || !page) return null
    const query = new URLSearchParams({ app_id: appId, app_key: appKey })
    return `https://external.api.yle.fi/v1/teletext/pages/${page}.json?${query.toString()}`
  },
  parse: parseYleTeletextGuide,
}

const GUIDES_BY_HOST: Record<string, GuideSource> = {
  'www.radiohelsinki.fi': RADIO_HELSINKI_GUIDE,
  'radiohelsinki.fi': RADIO_HELSINKI_GUIDE,
  'www.radioplay.fi': BAUER_GUIDE,
  'radioplay.fi': BAUER_GUIDE,
  'www.rayo.fi': BAUER_GUIDE,
  'rayo.fi': BAUER_GUIDE,
  'www.supla.fi': NELONEN_GUIDE,
  'supla.fi': NELONEN_GUIDE,
  'www.radiorock.fi': NELONEN_GUIDE,
  'radiorock.fi': NELONEN_GUIDE,
  'areena.yle.fi': YLE_TELETEXT_GUIDE,
  'yle.fi': YLE_TELETEXT_GUIDE,
}

function guideRequest(programmingUrl: string, now: number): string | null {
  if (!parserForUrl(programmingUrl)) return null
  try {
    const pageUrl = new URL(programmingUrl)
    return GUIDES_BY_HOST[pageUrl.hostname]?.url(now, pageUrl) ?? null
  } catch {
    return null
  }
}

/** Whether a station's programme page has a schedule feed Tahti can read
 * (and is not switched off with `NOW_PLAYING_DISABLED_HOSTS`). */
export function hasProgrammeGuide(programmingUrl: string): boolean {
  return guideRequest(programmingUrl, Date.now()) !== null
}

/** The station's next programmes, soonest first; empty when the feed
 * could not be read. */
export async function fetchProgrammeGuide(
  programmingUrl: string,
  fetchImpl: typeof fetch = fetch,
  now: Date = new Date(),
): Promise<ProgrammeAiring[]> {
  const request = guideRequest(programmingUrl, now.getTime())
  if (!request) return []
  const source = GUIDES_BY_HOST[new URL(programmingUrl).hostname]!
  try {
    const res = await fetchImpl(request, {
      headers: { 'User-Agent': NOW_PLAYING_USER_AGENT },
    })
    if (!res.ok) return []
    return source.parse(await res.text(), now)
  } catch {
    return []
  }
}
