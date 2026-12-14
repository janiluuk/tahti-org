// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

/**
 * Best-effort "now playing" scrape for internet radio stations. The worker
 * runs it for stations a user has added, refetched past a staleness window
 * (apps/worker/src/jobs/internet-radio-now-playing-sync.ts); the API runs it
 * on demand, cached, for the station catalog (routes/internet-radio/now-playing.ts).
 *
 * There is no shared public API across Finnish commercial radio sites, so
 * this is a small per-host parser table rather than one generic client.
 * Each parser reads whatever the site's own server-rendered HTML already
 * exposes — no headless browser, no JS execution — so a parser returns
 * null (not an error) the moment a site's markup changes underneath it.
 * That's a deliberate tradeoff: silently going stale is fine, throwing and
 * failing the whole cron tick for every other station is not.
 */

export interface NowPlaying {
  title: string | null
  artist: string | null
}

type Parser = (body: string, pageUrl: URL) => NowPlaying | null

/** radiohelsinki.fi also renders the current show + song server-side:
 * `<div class="program-name current-program-title">CADIA</div>` plus
 * `.current-song-artist` / `.current-song-title`. That HTML sits behind the
 * site's page cache and lags several songs behind, so it is only the
 * fallback for when the live feed below is unavailable. */
const parseRadioHelsinki: Parser = (html) => {
  const program = /class="[^"]*current-program-title[^"]*">([^<]+)</.exec(html)?.[1]?.trim()
  const artist = /class="[^"]*current-song-artist[^"]*">([^<]+)</.exec(html)?.[1]?.trim()
  const title = /class="[^"]*current-song-title[^"]*">([^<]+)</.exec(html)?.[1]?.trim()
  return radioHelsinkiNowPlaying(program, artist, title)
}

function radioHelsinkiNowPlaying(
  program: string | undefined,
  artist: string | undefined,
  title: string | undefined,
): NowPlaying | null {
  if (!program && !artist && !title) return null
  return {
    title: program || null,
    artist: artist && title ? `${artist} — ${title}` : artist || title || null,
  }
}

interface RadioHelsinkiFeed {
  programs?: { current?: { program_title?: unknown } | null } | null
  last_playing?: ({ artist?: unknown; song?: unknown } | null)[] | null
}

function trimmedString(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

/** The JSON the site's own player polls every 20 seconds to fill in the
 * show and song: `programs.current` and `last_playing[0]`, newest first.
 * The file is briefly empty while the site rewrites it. */
const parseRadioHelsinkiFeed: Parser = (body) => {
  let feed: RadioHelsinkiFeed
  try {
    feed = JSON.parse(body) as RadioHelsinkiFeed
  } catch {
    return null
  }
  const song = Array.isArray(feed?.last_playing) ? feed.last_playing[0] : undefined
  return radioHelsinkiNowPlaying(
    trimmedString(feed?.programs?.current?.program_title),
    trimmedString(song?.artist),
    trimmedString(song?.song),
  )
}

/** The feed is served with an eight-day max-age, so the site busts caches
 * with a `dt` that changes every 20 seconds; this does the same. */
const RADIO_HELSINKI_FEED_BUCKET_MS = 20_000

function radioHelsinkiFeedUrl(now: number): string {
  const bucket = Math.floor(now / RADIO_HELSINKI_FEED_BUCKET_MS) * RADIO_HELSINKI_FEED_BUCKET_MS
  return `https://www.radiohelsinki.fi/wp-content/djonline.js?dt=${bucket}`
}

/** The station slug of a radioplay.fi / rayo.fi page: `/nrj` → `nrj`. */
function bauerStationSlug(pageUrl: URL): string | undefined {
  return pageUrl.pathname.split('/').filter(Boolean)[0]?.toLowerCase()
}

/** radioplay.fi (now redirecting to rayo.fi; Bauer Media — NRJ, Radio Nova)
 * embeds a hydration state blob with `stationsById`, one entry per Bauer
 * station, each with its own `stationNowPlaying`. Only this page's station
 * entry (keyed by the URL slug) is read: other entries are other stations. */
const parseBauerRadioplay: Parser = (html, pageUrl) => {
  const slug = bauerStationSlug(pageUrl)
  if (!slug) return null
  const start = html.indexOf(`"${slug}":{"stationId"`)
  if (start < 0) return null
  const entry = html.slice(start, start + 6000)
  const nowPlaying =
    /"stationNowPlaying":\{[^{}]*?"nowPlayingTrack":"([^"]*)","nowPlayingArtist":"([^"]*)"/.exec(
      entry,
    )
  const track = nowPlaying?.[1]?.trim()
  const artist = nowPlaying?.[2]?.trim()
  return track || artist ? { title: track || null, artist: artist || null } : null
}

/** Bauer's own listen API station codes for the catalog stations (the
 * `stationCode` in their page state). */
const BAUER_STATION_CODES: Record<string, string> = {
  nrj: 'nrj',
  'radio-nova': 'nfi',
}

/** The Planet Radio station code behind a rayo.fi / radioplay.fi page. */
export function bauerStationCode(pageUrl: URL): string | null {
  return BAUER_STATION_CODES[bauerStationSlug(pageUrl) ?? ''] ?? null
}

function bauerFeedUrl(pageUrl: URL): string | null {
  const code = bauerStationCode(pageUrl)
  return code ? `https://listenapi.planetradio.co.uk/api9.2/nowplaying/${code}` : null
}

interface BauerNowPlayingFeed {
  EventType?: unknown
  TrackTitle?: unknown
  ArtistName?: unknown
}

/** The same per-station now-playing the Bauer player uses; only a song
 * event (`EventType` S) names a track. */
const parseBauerFeed: Parser = (body) => {
  let feed: BauerNowPlayingFeed
  try {
    feed = JSON.parse(body) as BauerNowPlayingFeed
  } catch {
    return null
  }
  if (feed?.EventType !== 'S') return null
  const title = trimmedString(feed.TrackTitle)
  const artist = trimmedString(feed.ArtistName)
  return title || artist ? { title: title ?? null, artist: artist ?? null } : null
}

/** The Next.js app-router pages of supla.fi (and radiorock.fi, which serves
 * the same app) stream their server state as `self.__next_f.push([1,"…"])`
 * chunks. The chunks are string literals of one JSON-ish document; decoding
 * and joining them is what React does, and leaves the station's own
 * `radio_overview` item readable. */
function nextFlightPayload(html: string): string {
  const chunks: string[] = []
  for (const match of html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) {
    try {
      chunks.push(JSON.parse(match[1] as string) as string)
    } catch {
      return ''
    }
  }
  return chunks.join('')
}

/** The JSON array that starts at `key` (`"playlist":`), found by bracket
 * matching that respects string literals; null if it is missing or cut off. */
function jsonArrayAfter(source: string, key: string, from: number): unknown[] | null {
  const keyAt = source.indexOf(key, from)
  if (keyAt < 0) return null
  const start = keyAt + key.length
  if (source[start] !== '[') return null
  let depth = 0
  let inString = false
  for (let i = start; i < source.length; i++) {
    const ch = source[i]
    if (inString) {
      if (ch === '\\') i++
      else if (ch === '"') inString = false
    } else if (ch === '"') inString = true
    else if (ch === '[') depth++
    else if (ch === ']' && --depth === 0) {
      try {
        const parsed: unknown = JSON.parse(source.slice(start, i + 1))
        return Array.isArray(parsed) ? parsed : null
      } catch {
        return null
      }
    }
  }
  return null
}

export interface NelonenScheduleEntry {
  title?: unknown
  start_time?: unknown
  end_time?: unknown
}

interface NelonenPlaylistEntry {
  title?: unknown
  start_time?: unknown
}

function timeOf(value: unknown): number {
  return typeof value === 'string' ? Date.parse(value) : Number.NaN
}

/** Nelonen Media's Supla radio page (Radio Rock, Radio Suomipop) renders the
 * station's `radio_overview` into its server payload: `schedule` (today's
 * shows, with start and end) and `playlist` (played songs, newest first, as
 * "Artist - Title"). The show is the one whose slot covers now; the song is
 * the newest playlist entry. The component API the payload came from answers
 * with empty lists when called directly, so the page is the source. */
export function nelonenSchedule(html: string): NelonenScheduleEntry[] {
  const payload = nextFlightPayload(html)
  const overview = payload.indexOf('"type":"radio_overview"')
  if (overview < 0) return []
  return (jsonArrayAfter(payload, '"schedule":', overview) ?? []) as NelonenScheduleEntry[]
}

const parseNelonenRadio: Parser = (html) => {
  const payload = nextFlightPayload(html)
  const overview = payload.indexOf('"type":"radio_overview"')
  if (overview < 0) return null
  const now = Date.now()
  const schedule = nelonenSchedule(html)
  const playlist = (jsonArrayAfter(payload, '"playlist":', overview) ??
    []) as NelonenPlaylistEntry[]
  const show = schedule.find((entry) => {
    return timeOf(entry?.start_time) <= now && now < timeOf(entry?.end_time)
  })
  const song = playlist
    .filter((entry) => trimmedString(entry?.title))
    .sort((a, b) => timeOf(b?.start_time) - timeOf(a?.start_time) || 0)[0]
  const title = trimmedString(show?.title)
  const artist = trimmedString(song?.title)?.replace(' - ', ' — ')
  return title || artist ? { title: title ?? null, artist: artist ?? null } : null
}

/** areena.api.yle.fi — the same API Areena's radio page polls every minute
 * for "Nyt soi" (`/v1/songs/current.json?serviceId=…`). Yle requires an
 * app_id/app_key on it; they are read from the environment (a registered
 * Yle developer key), never shipped in the source. Without them YleX gets no
 * now-playing. */
const YLE_SERVICE_IDS_BY_PAGE: Record<string, string> = {
  'areena.yle.fi/podcastit/ohjelmat/57-japrnp7w2': 'ylex',
  'areena.yle.fi/podcastit/ohjelmat/yle-x': 'ylex',
  'areena.yle.fi/audio/ohjelmat/yle-x': 'ylex',
  'yle.fi/ylex': 'ylex',
}

export function envValue(name: string): string | undefined {
  const value = typeof process === 'undefined' ? undefined : process.env[name]
  return value?.trim() || undefined
}

function yleFeedUrl(pageUrl: URL): string | null {
  const appId = envValue('YLE_AREENA_APP_ID')
  const appKey = envValue('YLE_AREENA_APP_KEY')
  const page = `${pageUrl.hostname}${pageUrl.pathname}`.replace(/\/+$/, '').toLowerCase()
  const serviceId = YLE_SERVICE_IDS_BY_PAGE[page]
  if (!appId || !appKey || !serviceId) return null
  const query = new URLSearchParams({ serviceId, app_id: appId, app_key: appKey })
  return `https://areena.api.yle.fi/v1/songs/current.json?${query.toString()}`
}

interface YleSongFeed {
  data?: { title?: unknown; performer?: unknown } | null
}

/** `data` is absent between songs (talk, news, the quiet hours). */
const parseYleFeed: Parser = (body) => {
  let feed: YleSongFeed
  try {
    feed = JSON.parse(body) as YleSongFeed
  } catch {
    return null
  }
  const title = trimmedString(feed?.data?.title)
  const artist = trimmedString(feed?.data?.performer)
  return title || artist ? { title: title ?? null, artist: artist ?? null } : null
}

/** "Artist - Title" (ICY / citrus3) → the same song line Radio Helsinki
 * puts in `artist` (`Artist — Title`), with no programme name. */
function parseArtistDashTitle(raw: string | undefined): NowPlaying | null {
  const text = raw?.trim()
  if (!text) return null
  const parts = /^(.+?)\s+-\s+(.+)$/.exec(text)
  if (parts) {
    return { title: null, artist: `${parts[1].trim()} — ${parts[2].trim()}` }
  }
  return { title: text, artist: null }
}

/** FinnRadio's Wix ohjelmaopas is marketing copy — no schedule grid to
 * scrape. The site embeds a citrus3 MCP widget that polls
 * `/json/stream/finnradio` when that mount is up; the stream listeners
 * actually hear is BR Logic Icecast, which announces the track as ICY
 * `StreamTitle` ("Artist - Title"). Browsers cannot read `icy-metaint`
 * (not CORS-exposed), so this feed runs server-side the same way Radio
 * Helsinki's djonline.js does. */
const FINNRADIO_CITRUS3_URL = 'https://s11.citrus3.com:2020/json/stream/finnradio'
const FINNRADIO_STREAM_URL = 'https://servidor39-5.brlogic.com:7076/live'

interface Citrus3StreamFeed {
  status?: unknown
  nowplaying?: unknown
}

const parseCitrus3Stream: Parser = (body) => {
  let feed: Citrus3StreamFeed
  try {
    feed = JSON.parse(body) as Citrus3StreamFeed
  } catch {
    return null
  }
  if (feed?.status !== true) return null
  return parseArtistDashTitle(trimmedString(feed.nowplaying))
}

async function readIcyStreamTitle(
  streamUrl: string,
  fetchImpl: typeof fetch,
): Promise<string | null> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 5_000)
  try {
    const res = await fetchImpl(streamUrl, {
      headers: {
        'Icy-MetaData': '1',
        'User-Agent': NOW_PLAYING_USER_AGENT,
      },
      signal: controller.signal,
    })
    if (!res.ok || !res.body) return null
    const metaint = Number(res.headers.get('icy-metaint'))
    if (!Number.isFinite(metaint) || metaint <= 0) {
      void Promise.resolve(res.body.cancel?.()).catch(() => {})
      return null
    }
    const reader = res.body.getReader()
    let buffered = new Uint8Array(0)
    let audioBytesToSkip = metaint

    const append = (chunk: Uint8Array) => {
      const next = new Uint8Array(buffered.length + chunk.length)
      next.set(buffered)
      next.set(chunk, buffered.length)
      buffered = next
    }

    while (audioBytesToSkip > 0) {
      const { value, done } = await reader.read()
      if (done || !value) return null
      if (value.length <= audioBytesToSkip) {
        audioBytesToSkip -= value.length
      } else {
        append(value.slice(audioBytesToSkip))
        audioBytesToSkip = 0
      }
    }

    while (buffered.length < 1) {
      const { value, done } = await reader.read()
      if (done || !value) return null
      append(value)
    }
    const metaLength = buffered[0]! * 16
    while (buffered.length < 1 + metaLength) {
      const { value, done } = await reader.read()
      if (done || !value) return null
      append(value)
    }
    const metaText = decodeIcyMetadata(buffered.slice(1, 1 + metaLength))
    void Promise.resolve(reader.cancel()).catch(() => {})
    return icyStreamTitle(metaText)
  } catch {
    return null
  } finally {
    clearTimeout(timeout)
  }
}

async function fetchFinnRadioNowPlaying(fetchImpl: typeof fetch): Promise<NowPlaying | null> {
  const citrus = await fetchAndParse(
    FINNRADIO_CITRUS3_URL,
    new URL('https://www.finnradio.live/ohjelmaopas'),
    parseCitrus3Stream,
    fetchImpl,
  )
  if (citrus) return citrus
  return parseArtistDashTitle(
    (await readIcyStreamTitle(FINNRADIO_STREAM_URL, fetchImpl)) ?? undefined,
  )
}

/** How to read one site: its programme page, and optionally a live feed
 * that is tried first because the page itself is cached or stale. A source
 * without `parse` has nothing readable on the page and is feed-only. */
export interface NowPlayingSource {
  parse?: Parser
  liveFeed?: { url: (pageUrl: URL, now: number) => string | null; parse: Parser }
  /** Binary or non-page live lookup (e.g. ICY), tried before `liveFeed`. */
  resolveLive?: (fetchImpl: typeof fetch) => Promise<NowPlaying | null>
}

const radioHelsinkiSource: NowPlayingSource = {
  parse: parseRadioHelsinki,
  liveFeed: { url: (_pageUrl, now) => radioHelsinkiFeedUrl(now), parse: parseRadioHelsinkiFeed },
}

const bauerRadioplaySource: NowPlayingSource = {
  parse: parseBauerRadioplay,
  liveFeed: { url: bauerFeedUrl, parse: parseBauerFeed },
}

const nelonenRadioSource: NowPlayingSource = { parse: parseNelonenRadio }

const yleSource: NowPlayingSource = {
  liveFeed: { url: (pageUrl) => yleFeedUrl(pageUrl), parse: parseYleFeed },
}

const finnRadioSource: NowPlayingSource = {
  resolveLive: fetchFinnRadioNowPlaying,
}

const SOURCES_BY_HOST: Record<string, NowPlayingSource> = {
  'www.radiorock.fi': nelonenRadioSource,
  'radiorock.fi': nelonenRadioSource,
  'www.supla.fi': nelonenRadioSource,
  'supla.fi': nelonenRadioSource,
  'areena.yle.fi': yleSource,
  'yle.fi': yleSource,
  'www.radiohelsinki.fi': radioHelsinkiSource,
  'radiohelsinki.fi': radioHelsinkiSource,
  'www.radioplay.fi': bauerRadioplaySource,
  'radioplay.fi': bauerRadioplaySource,
  'www.rayo.fi': bauerRadioplaySource,
  'rayo.fi': bauerRadioplaySource,
  'www.finnradio.live': finnRadioSource,
  'finnradio.live': finnRadioSource,
}

/** Sent with every programme page fetch, so a station can see who is
 * asking and where to complain. */
export const NOW_PLAYING_USER_AGENT = 'TahtiBot/1.0 (+https://tahti.live; now-playing)'

/** Pages listed in `NOW_PLAYING_DISABLED_HOSTS` (comma separated: a host
 * such as `radioplay.fi`, or a host and path such as `radioplay.fi/nrj` for
 * one station on a shared site) are never fetched: the switch for a station
 * whose page changed or that asked us to stop, without a deploy. */
export function disabledNowPlayingHosts(): string[] {
  const raw = typeof process === 'undefined' ? '' : process.env.NOW_PLAYING_DISABLED_HOSTS
  return (raw ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean)
}

/** Null means "no parser for this host" — a real, expected, non-error
 * outcome. */
export function parserForUrl(
  programmingUrl: string,
  disabledHosts: readonly string[] = disabledNowPlayingHosts(),
): NowPlayingSource | null {
  let parsed: URL
  try {
    parsed = new URL(programmingUrl)
  } catch {
    return null
  }
  const source = SOURCES_BY_HOST[parsed.hostname]
  if (!source) return null
  const page = `${parsed.hostname.replace(/^www\./, '')}${parsed.pathname}`.toLowerCase()
  const disabled = disabledHosts.some((entry) => {
    const bare = entry.replace(/^www\./, '').replace(/\/+$/, '')
    return page === bare || page.startsWith(`${bare}/`)
  })
  return disabled ? null : source
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '\u2013',
  mdash: '\u2014',
  hellip: '\u2026',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
}

/** Turns HTML entities a station page left in its text (`&#039;`,
 * `&amp;`, `&rsquo;`) back into the characters they stand for. */
export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, body: string) => {
    if (body[0] === '#') {
      const code =
        body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : Number(body.slice(1))
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : entity
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? entity
  })
}

/** ICY metadata is UTF-8 on most current servers and Latin-1 on older
 * ones; read it as UTF-8 and fall back when the bytes are not valid UTF-8. */
export function decodeIcyMetadata(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('latin1').decode(bytes)
  }
}

/** The StreamTitle value, apostrophes inside the title kept. */
export function icyStreamTitle(metaText: string): string | null {
  const match = /StreamTitle='(.*?)';/s.exec(metaText) ?? /StreamTitle='(.*)'/s.exec(metaText)
  return match?.[1] ? decodeHtmlEntities(match[1]).trim() || null : null
}

function cleanNowPlaying(value: NowPlaying | null): NowPlaying | null {
  if (!value) return null
  const clean = (part: string | null) => (part ? decodeHtmlEntities(part).trim() || null : null)
  return { ...value, title: clean(value.title), artist: clean(value.artist) }
}

/** What a station is playing, from its programme page or live feed, with
 * HTML entities decoded. */
export async function fetchNowPlaying(
  programmingUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<NowPlaying | null> {
  return cleanNowPlaying(await readNowPlaying(programmingUrl, fetchImpl))
}

async function readNowPlaying(
  programmingUrl: string,
  fetchImpl: typeof fetch,
): Promise<NowPlaying | null> {
  const source = parserForUrl(programmingUrl)
  if (!source) return null
  const pageUrl = new URL(programmingUrl)
  if (source.resolveLive) {
    const resolved = await source.resolveLive(fetchImpl)
    if (resolved) return resolved
  }
  const feedUrl = source.liveFeed?.url(pageUrl, Date.now())
  if (source.liveFeed && feedUrl) {
    const live = await fetchAndParse(feedUrl, pageUrl, source.liveFeed.parse, fetchImpl)
    if (live) return live
  }
  if (!source.parse) return null
  return fetchAndParse(programmingUrl, pageUrl, source.parse, fetchImpl)
}

async function fetchAndParse(
  url: string,
  pageUrl: URL,
  parse: Parser,
  fetchImpl: typeof fetch,
): Promise<NowPlaying | null> {
  try {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': NOW_PLAYING_USER_AGENT },
    })
    if (!res.ok) return null
    return parse(await res.text(), pageUrl)
  } catch {
    return null
  }
}
