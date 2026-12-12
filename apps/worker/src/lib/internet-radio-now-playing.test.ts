// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterEach, describe, it, expect, vi } from 'vitest'
import { fetchNowPlaying, parserForUrl } from './internet-radio-now-playing.js'
import {
  decodeHtmlEntities,
  decodeIcyMetadata,
  icyStreamTitle,
  NOW_PLAYING_USER_AGENT,
} from '@tahti/shared'

// Trimmed to the exact markup shape each parser matches — confirmed against
// a live fetch of the real page on 2026-09-16, not fabricated from scratch.
const RADIO_HELSINKI_FRAGMENT = `
  <div class="current-song ">
    <h2 class="assistive-text">Nyt soi</h2>
    <div class="program-name current-program-title">CADIA</div>
    <div class="artist current-song-artist">Bloc Party</div>
    <div class="title current-song-title">Positive Tension</div>
  </div>
`

// Shape of www.radiohelsinki.fi/wp-content/djonline.js, trimmed from a live
// fetch on 2026-10-26.
const RADIO_HELSINKI_FEED = JSON.stringify({
  programs: {
    current: {
      type: 'ondemand',
      program_title: 'MITÄ TÄÄLLÄ TAPAHTUU',
      begin: '2026-10-26 18:00:00',
      end: '2026-10-27 00:00:00',
    },
    next: [],
  },
  last_playing: [
    {
      id: '58366',
      artist: 'Beach House',
      song: 'On the Sea ',
      length: '05:25',
      _start: 1793042107,
    },
    {
      id: '54756',
      artist: 'Feist',
      song: 'Calling All the Gods',
      length: '03:49',
      _start: 1793041818,
    },
  ],
  generated: '2026-10-26 21:19:00',
})

function respondByUrl(bodies: { feed?: string | null; page?: string | null }) {
  return vi.fn((url: string) => {
    const body =
      url.includes('/wp-content/djonline.js') ||
      url.includes('listenapi.planetradio.co.uk') ||
      url.includes('areena.api.yle.fi')
        ? bodies.feed
        : bodies.page
    return Promise.resolve(
      body == null ? { ok: false } : { ok: true, text: () => Promise.resolve(body) },
    )
  })
}

// Trimmed from rayo.fi/nrj on 2026-10-26: one stationsById entry per Bauer
// station, each with its own stationNowPlaying.
const BAUER_RADIOPLAY_FRAGMENT = `
  <script>window.__STATE__ = {"player":{"stationNowPlaying":{"nowPlayingTrackId":0,"nowPlayingTrack":"","nowPlayingArtist":""}},
  "stationList":{"stationsById":{"auran-aallot":{"stationId":480,"stationCode":"aaf","stationName":"Auran Aallot","stationNowPlaying":{"nowPlayingTrackId":13576,"nowPlayingTrack":"Woman In Love","nowPlayingArtist":"Barbra Streisand","nowPlayingImage":""}},
  "nrj":{"stationId":334,"stationCode":"nrj","stationName":"NRJ","stationNowPlaying":{"nowPlayingTrackId":103526,"nowPlayingTrack":"Pray For Me","nowPlayingArtist":"The Weeknd and Kendrick Lamar","nowPlayingImage":""}},
  "radio-nova":{"stationId":254,"stationCode":"nfi","stationName":"Radio Nova","stationNowPlaying":{"nowPlayingTrackId":0,"nowPlayingTrack":"","nowPlayingArtist":"","nowPlayingImage":""}},
  "ysari":{"stationId":426,"stationCode":"ysf","stationName":"Ysäri","stationNowPlaying":{"nowPlayingTrackId":5868,"nowPlayingTrack":"If You Had My Love","nowPlayingArtist":"Jennifer Lopez","nowPlayingImage":""}}}}}</script>
`

const BAUER_FEED = JSON.stringify({
  EventType: 'S',
  TrackTitle: 'The Show Must Go On',
  ArtistName: 'Queen',
})

function flightPage(payload: string): string {
  return `<html><body><script>self.__next_f.push([1,${JSON.stringify(payload)}])</script></body></html>`
}

// Trimmed from www.supla.fi/radiorock on 2026-12-05: the `radio_overview` item
// the page server-renders (schedule + playlist, newest song first), after an
// unrelated carousel with a playlist of its own that must not be read.
const NELONEN_RADIO_PAYLOAD = `69:[null,["$","$L7d",null,{"component":{"id":"3012","type":"container","items":[{"id":"7","type":"carousel","playlist":[{"title":"Decoy - Not This One","start_time":"2026-12-05T01:59:00Z"}]},{"id":"52","type":"radio_overview","title":"Radio Rock","description":"Radio Rock on omapäinen.","schedule":[{"title":"Jussi 69:n lauantaibrunssi","description":"Klo 12 kaikki on mahdollista.","media":{"image":{"url":"https://img.nm-ovp.nelonenmedia.fi/a.jpg"}},"start_time":"2026-12-05T10:00:00Z","end_time":"2026-12-05T13:00:00Z"},{"title":"Rakkaudesta lajiin","description":"Rockia [ja tarinoita].","start_time":"2026-12-05T13:00:00Z","end_time":"2026-12-05T15:00:00Z"}],"playlist":[{"title":"Papa Roach - Blood Brothers","start_time":"2026-12-05T01:45:47Z","media":null},{"title":"Foo Fighters - Walk","start_time":"2026-12-05T01:39:10Z","media":null},{"title":"The Gaslight Anthem - \\"45\\"","start_time":"2026-12-05T01:22:45Z","media":null}],"legend":[]}]}}]]`

const NELONEN_RADIO_PAGE = flightPage(NELONEN_RADIO_PAYLOAD)

// Trimmed from areena.api.yle.fi/v1/songs/current.json?serviceId=… on 2026-12-05.
const YLE_SONG_FEED = JSON.stringify({
  apiVersion: '1.3.12564',
  data: {
    title: 'Wild ones (feat. Sia)',
    performer: 'FLO RIDA',
    playCount: 0,
    startTime: '2026-12-05T17:56:29Z',
    endTime: '2026-12-05T17:59:40Z',
  },
})

describe('parserForUrl', () => {
  it('matches radiohelsinki.fi', () => {
    expect(parserForUrl('https://www.radiohelsinki.fi/ohjelmakartta/')).not.toBeNull()
  })

  it('matches radioplay.fi and rayo.fi', () => {
    expect(parserForUrl('https://www.radioplay.fi/nrj')).not.toBeNull()
    expect(parserForUrl('https://rayo.fi/nrj')).not.toBeNull()
  })

  it('matches the Nelonen Media radio pages', () => {
    expect(parserForUrl('https://www.radiorock.fi/')).not.toBeNull()
    expect(parserForUrl('https://www.supla.fi/suomipop')).not.toBeNull()
  })

  it('matches YleX on Areena', () => {
    expect(parserForUrl('https://areena.yle.fi/podcastit/ohjelmat/57-JAprnp7W2')).not.toBeNull()
  })

  it('matches FinnRadio', () => {
    expect(parserForUrl('https://www.finnradio.live/ohjelmaopas')).not.toBeNull()
    expect(parserForUrl('https://finnradio.live/')).not.toBeNull()
  })

  it('returns null for an unsupported host', () => {
    expect(parserForUrl('https://www.example.com/radio')).toBeNull()
  })

  it('returns null for an invalid URL', () => {
    expect(parserForUrl('not a url')).toBeNull()
  })

  it('skips a whole site that is switched off', () => {
    expect(parserForUrl('https://www.radioplay.fi/nrj', ['radioplay.fi'])).toBeNull()
    expect(parserForUrl('https://www.radiohelsinki.fi/', ['radioplay.fi'])).not.toBeNull()
  })

  it('skips one station on a shared site and keeps the others', () => {
    const off = ['www.radioplay.fi/nrj/']
    expect(parserForUrl('https://www.radioplay.fi/nrj', off)).toBeNull()
    expect(parserForUrl('https://radioplay.fi/nrj/kuuntele', off)).toBeNull()
    expect(parserForUrl('https://www.radioplay.fi/radio-nova', off)).not.toBeNull()
    expect(parserForUrl('https://www.radioplay.fi/nrjx', off)).not.toBeNull()
  })

  it('reads the switch from NOW_PLAYING_DISABLED_HOSTS', () => {
    vi.stubEnv('NOW_PLAYING_DISABLED_HOSTS', ' RadioHelsinki.fi , ')
    expect(parserForUrl('https://www.radiohelsinki.fi/ohjelmakartta/')).toBeNull()
    vi.unstubAllEnvs()
    expect(parserForUrl('https://www.radiohelsinki.fi/ohjelmakartta/')).not.toBeNull()
  })
})

describe('fetchNowPlaying', () => {
  it('decodes HTML entities the station feed leaves in names', async () => {
    vi.useFakeTimers({ now: new Date('2026-10-26T19:19:28.500Z') })
    const feed = RADIO_HELSINKI_FEED.replace('Beach House', 'Star&#039;s Revenge').replace(
      'On the Sea ',
      'Don&rsquo;t Worry &amp; Dynamite',
    )
    const result = await fetchNowPlaying(
      'https://www.radiohelsinki.fi/ohjelmakartta/',
      respondByUrl({ feed, page: RADIO_HELSINKI_FRAGMENT }) as unknown as typeof fetch,
    )
    vi.useRealTimers()
    expect(result?.artist).toBe("Star's Revenge — Don\u2019t Worry & Dynamite")
  })

  it('reads Radio Helsinki from the live feed the site itself polls', async () => {
    vi.useFakeTimers({ now: new Date('2026-10-26T19:19:28.500Z') })
    const fetchMock = respondByUrl({ feed: RADIO_HELSINKI_FEED, page: RADIO_HELSINKI_FRAGMENT })
    const result = await fetchNowPlaying(
      'https://www.radiohelsinki.fi/ohjelmakartta/',
      fetchMock as unknown as typeof fetch,
    )
    vi.useRealTimers()
    expect(result).toEqual({
      title: 'MITÄ TÄÄLLÄ TAPAHTUU',
      artist: 'Beach House — On the Sea',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `https://www.radiohelsinki.fi/wp-content/djonline.js?dt=${Date.parse('2026-10-26T19:19:20Z')}`,
    )
  })

  it('falls back to the Radio Helsinki page while the feed is being rewritten', async () => {
    const fetchMock = respondByUrl({ feed: '', page: RADIO_HELSINKI_FRAGMENT })
    const result = await fetchNowPlaying(
      'https://www.radiohelsinki.fi/ohjelmakartta/',
      fetchMock as unknown as typeof fetch,
    )
    expect(result).toEqual({ title: 'CADIA', artist: 'Bloc Party — Positive Tension' })
    expect(fetchMock.mock.calls[1]?.[0]).toBe('https://www.radiohelsinki.fi/ohjelmakartta/')
  })

  it('falls back to the Radio Helsinki page when the feed is unreachable', async () => {
    const fetchMock = respondByUrl({ feed: null, page: RADIO_HELSINKI_FRAGMENT })
    const result = await fetchNowPlaying(
      'https://www.radiohelsinki.fi/ohjelmakartta/',
      fetchMock as unknown as typeof fetch,
    )
    expect(result).toEqual({ title: 'CADIA', artist: 'Bloc Party — Positive Tension' })
  })

  it('reads the Radio Helsinki show when no song is listed', async () => {
    const feed = JSON.stringify({
      programs: { current: { program_title: 'CADIA' } },
      last_playing: [],
    })
    const fetchMock = respondByUrl({ feed, page: RADIO_HELSINKI_FRAGMENT })
    const result = await fetchNowPlaying(
      'https://www.radiohelsinki.fi/ohjelmakartta/',
      fetchMock as unknown as typeof fetch,
    )
    expect(result).toEqual({ title: 'CADIA', artist: null })
  })

  it('parses Radio Helsinki program + song from the page', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      text: () => Promise.resolve(RADIO_HELSINKI_FRAGMENT),
    })
    const result = await fetchNowPlaying(
      'https://www.radiohelsinki.fi/ohjelmakartta/',
      fetchMock as unknown as typeof fetch,
    )
    expect(result).toEqual({ title: 'CADIA', artist: 'Bloc Party — Positive Tension' })
    expect(fetchMock.mock.calls[0]?.[1]).toEqual({
      headers: { 'User-Agent': NOW_PLAYING_USER_AGENT },
    })
  })

  it("reads a Bauer station from its own entry, never a sibling station's", async () => {
    const fetchMock = respondByUrl({ feed: null, page: BAUER_RADIOPLAY_FRAGMENT })
    const result = await fetchNowPlaying(
      'https://www.radioplay.fi/nrj',
      fetchMock as unknown as typeof fetch,
    )
    expect(result).toEqual({ title: 'Pray For Me', artist: 'The Weeknd and Kendrick Lamar' })
  })

  it("reads Bauer's live feed for the station first", async () => {
    const fetchMock = respondByUrl({ feed: BAUER_FEED, page: BAUER_RADIOPLAY_FRAGMENT })
    const result = await fetchNowPlaying(
      'https://www.radioplay.fi/radio-nova',
      fetchMock as unknown as typeof fetch,
    )
    expect(result).toEqual({ title: 'The Show Must Go On', artist: 'Queen' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://listenapi.planetradio.co.uk/api9.2/nowplaying/nfi',
    )
  })

  it('answers nothing rather than guess when the station entry is empty', async () => {
    const fetchMock = respondByUrl({ feed: null, page: BAUER_RADIOPLAY_FRAGMENT })
    expect(
      await fetchNowPlaying('https://rayo.fi/radio-nova', fetchMock as unknown as typeof fetch),
    ).toBeNull()
  })

  it('ignores a Bauer feed event that is not a song', async () => {
    const fetchMock = respondByUrl({
      feed: JSON.stringify({ EventType: 'A', TrackTitle: 'Advert', ArtistName: '' }),
      page: BAUER_RADIOPLAY_FRAGMENT,
    })
    const result = await fetchNowPlaying(
      'https://rayo.fi/nrj',
      fetchMock as unknown as typeof fetch,
    )
    expect(result).toEqual({ title: 'Pray For Me', artist: 'The Weeknd and Kendrick Lamar' })
  })

  it('returns null for a host with no parser, without fetching', async () => {
    const fetchMock = vi.fn()
    const result = await fetchNowPlaying(
      'https://www.example.com/radio',
      fetchMock as unknown as typeof fetch,
    )
    expect(result).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('returns null on a non-ok response instead of throwing', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false })
    const result = await fetchNowPlaying(
      'https://www.radiohelsinki.fi/ohjelmakartta/',
      fetchMock as unknown as typeof fetch,
    )
    expect(result).toBeNull()
  })

  it('returns null when fetch rejects instead of throwing', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('network down'))
    const result = await fetchNowPlaying(
      'https://www.radiohelsinki.fi/ohjelmakartta/',
      fetchMock as unknown as typeof fetch,
    )
    expect(result).toBeNull()
  })
})

describe('fetchNowPlaying: Nelonen Media radio pages', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('reads the current show and newest song from the Radio Rock page', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-05T11:30:00Z') })
    const fetchMock = respondByUrl({ page: NELONEN_RADIO_PAGE })
    const result = await fetchNowPlaying(
      'https://www.radiorock.fi/',
      fetchMock as unknown as typeof fetch,
    )
    expect(result).toEqual({
      title: 'Jussi 69:n lauantaibrunssi',
      artist: 'Papa Roach — Blood Brothers',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://www.radiorock.fi/')
  })

  it('reads the Suomipop page the same way', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-05T13:30:00Z') })
    const fetchMock = respondByUrl({ page: NELONEN_RADIO_PAGE })
    const result = await fetchNowPlaying(
      'https://www.supla.fi/suomipop',
      fetchMock as unknown as typeof fetch,
    )
    expect(result).toEqual({
      title: 'Rakkaudesta lajiin',
      artist: 'Papa Roach — Blood Brothers',
    })
  })

  it('gives only the song when no show covers the time', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-05T02:00:00Z') })
    const fetchMock = respondByUrl({ page: NELONEN_RADIO_PAGE })
    const result = await fetchNowPlaying(
      'https://www.radiorock.fi/',
      fetchMock as unknown as typeof fetch,
    )
    expect(result).toEqual({ title: null, artist: 'Papa Roach — Blood Brothers' })
  })

  it('takes the newest song even when the playlist is not ordered', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-05T02:00:00Z') })
    const payload = NELONEN_RADIO_PAYLOAD.replace(
      '"playlist":[{"title":"Papa Roach - Blood Brothers","start_time":"2026-12-05T01:45:47Z","media":null},{"title":"Foo Fighters - Walk","start_time":"2026-12-05T01:39:10Z","media":null}',
      '"playlist":[{"title":"Foo Fighters - Walk","start_time":"2026-12-05T01:39:10Z","media":null},{"title":"Papa Roach - Blood Brothers","start_time":"2026-12-05T01:45:47Z","media":null}',
    )
    const fetchMock = respondByUrl({ page: flightPage(payload) })
    const result = await fetchNowPlaying(
      'https://www.radiorock.fi/',
      fetchMock as unknown as typeof fetch,
    )
    expect(result?.artist).toBe('Papa Roach — Blood Brothers')
  })

  it('reads the show when the playlist is empty', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-05T11:30:00Z') })
    const payload = NELONEN_RADIO_PAYLOAD.replace(
      /"playlist":\[\{"title":"Papa.*?\}\],"legend"/,
      '"playlist":[],"legend"',
    )
    const fetchMock = respondByUrl({ page: flightPage(payload) })
    const result = await fetchNowPlaying(
      'https://www.radiorock.fi/',
      fetchMock as unknown as typeof fetch,
    )
    expect(result).toEqual({ title: 'Jussi 69:n lauantaibrunssi', artist: null })
  })

  it('answers nothing for a page without a radio overview', async () => {
    const fetchMock = respondByUrl({
      page: flightPage(
        '1:[["$","div",null,{"playlist":[{"title":"A - B","start_time":"2026-12-05T01:00:00Z"}]}]]',
      ),
    })
    expect(
      await fetchNowPlaying(
        'https://www.supla.fi/some-series',
        fetchMock as unknown as typeof fetch,
      ),
    ).toBeNull()
  })

  it('answers nothing when the page has no flight payload', async () => {
    const fetchMock = respondByUrl({ page: '<html><body>consent wall</body></html>' })
    expect(
      await fetchNowPlaying('https://www.radiorock.fi/', fetchMock as unknown as typeof fetch),
    ).toBeNull()
  })
})

describe('fetchNowPlaying: YleX', () => {
  const YLEX_PAGE = 'https://areena.yle.fi/podcastit/ohjelmat/57-JAprnp7W2'

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('reads the current song from the Areena song feed', async () => {
    vi.stubEnv('YLE_AREENA_APP_ID', 'tahti-id')
    vi.stubEnv('YLE_AREENA_APP_KEY', 'tahti-key')
    const fetchMock = respondByUrl({ feed: YLE_SONG_FEED })
    const result = await fetchNowPlaying(YLEX_PAGE, fetchMock as unknown as typeof fetch)
    expect(result).toEqual({ title: 'Wild ones (feat. Sia)', artist: 'FLO RIDA' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://areena.api.yle.fi/v1/songs/current.json?serviceId=ylex&app_id=tahti-id&app_key=tahti-key',
    )
  })

  it('also resolves YleX from the old Areena URL and yle.fi/ylex', async () => {
    vi.stubEnv('YLE_AREENA_APP_ID', 'id')
    vi.stubEnv('YLE_AREENA_APP_KEY', 'key')
    for (const url of ['https://areena.yle.fi/audio/ohjelmat/yle-x', 'https://yle.fi/ylex/']) {
      const fetchMock = respondByUrl({ feed: YLE_SONG_FEED })
      const result = await fetchNowPlaying(url, fetchMock as unknown as typeof fetch)
      expect(result?.title).toBe('Wild ones (feat. Sia)')
    }
  })

  it('answers nothing between songs, when the feed carries no data', async () => {
    vi.stubEnv('YLE_AREENA_APP_ID', 'id')
    vi.stubEnv('YLE_AREENA_APP_KEY', 'key')
    const fetchMock = respondByUrl({ feed: JSON.stringify({ apiVersion: '1.3.12564' }) })
    expect(await fetchNowPlaying(YLEX_PAGE, fetchMock as unknown as typeof fetch)).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not fetch anything without Yle credentials', async () => {
    const fetchMock = vi.fn()
    expect(await fetchNowPlaying(YLEX_PAGE, fetchMock as unknown as typeof fetch)).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not guess a service for an unknown Areena page', async () => {
    vi.stubEnv('YLE_AREENA_APP_ID', 'id')
    vi.stubEnv('YLE_AREENA_APP_KEY', 'key')
    const fetchMock = vi.fn()
    expect(
      await fetchNowPlaying(
        'https://areena.yle.fi/podcastit/ohjelmat/other',
        fetchMock as unknown as typeof fetch,
      ),
    ).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('answers nothing for a malformed feed', async () => {
    vi.stubEnv('YLE_AREENA_APP_ID', 'id')
    vi.stubEnv('YLE_AREENA_APP_KEY', 'key')
    const fetchMock = respondByUrl({ feed: '<html>403</html>' })
    expect(await fetchNowPlaying(YLEX_PAGE, fetchMock as unknown as typeof fetch)).toBeNull()
  })
})

const FINNRADIO_PAGE = 'https://www.finnradio.live/ohjelmaopas'
const FINNRADIO_CITRUS3 = 'https://s11.citrus3.com:2020/json/stream/finnradio'
const FINNRADIO_STREAM = 'https://servidor39-5.brlogic.com:7076/live'

/** ICY body: `metaint` silent audio bytes, then one metadata block. */
function icyBody(streamTitle: string, metaint = 16): Uint8Array {
  const meta = `StreamTitle='${streamTitle}';`
  const metaBlocks = Math.ceil(meta.length / 16)
  const padded = meta.padEnd(metaBlocks * 16, '\0')
  const body = new Uint8Array(metaint + 1 + metaBlocks * 16)
  body[metaint] = metaBlocks
  for (let i = 0; i < padded.length; i++) {
    body[metaint + 1 + i] = padded.charCodeAt(i)
  }
  return body
}

function icyResponse(streamTitle: string, metaint = 16) {
  const bytes = icyBody(streamTitle, metaint)
  return {
    ok: true,
    headers: {
      get: (name: string) => (name.toLowerCase() === 'icy-metaint' ? String(metaint) : null),
    },
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes)
        controller.close()
      },
    }),
  }
}

describe('fetchNowPlaying: FinnRadio', () => {
  it('reads the citrus3 widget feed first, as Artist — Title like Helsinki', async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url === FINNRADIO_CITRUS3) {
        return Promise.resolve({
          ok: true,
          text: () =>
            Promise.resolve(
              JSON.stringify({
                status: true,
                nowplaying: 'Dead City Monkees - This day',
              }),
            ),
        })
      }
      return Promise.resolve({ ok: false })
    })
    const result = await fetchNowPlaying(FINNRADIO_PAGE, fetchMock as unknown as typeof fetch)
    expect(result).toEqual({ title: null, artist: 'Dead City Monkees — This day' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[0]).toBe(FINNRADIO_CITRUS3)
  })

  it('falls back to the BR Logic ICY StreamTitle when citrus3 is offline', async () => {
    const fetchMock = vi.fn((url: string, _init?: RequestInit) => {
      if (url === FINNRADIO_CITRUS3) {
        return Promise.resolve({
          ok: true,
          text: () =>
            Promise.resolve(
              JSON.stringify({
                status: false,
                nowplaying: '',
              }),
            ),
        })
      }
      if (url === FINNRADIO_STREAM) {
        return Promise.resolve(icyResponse('Abandon All - Forever yours'))
      }
      return Promise.resolve({ ok: false })
    })
    const result = await fetchNowPlaying(FINNRADIO_PAGE, fetchMock as unknown as typeof fetch)
    expect(result).toEqual({ title: null, artist: 'Abandon All — Forever yours' })
    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      FINNRADIO_CITRUS3,
      FINNRADIO_STREAM,
    ])
    expect(fetchMock.mock.calls[1]?.[1]).toEqual({
      headers: {
        'Icy-MetaData': '1',
        'User-Agent': NOW_PLAYING_USER_AGENT,
      },
      signal: expect.any(AbortSignal),
    })
  })

  it('answers nothing when citrus3 is empty and the stream has no title', async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url === FINNRADIO_CITRUS3) {
        return Promise.resolve({
          ok: true,
          text: () => Promise.resolve(JSON.stringify({ status: false, nowplaying: '' })),
        })
      }
      if (url === FINNRADIO_STREAM) {
        return Promise.resolve(icyResponse(''))
      }
      return Promise.resolve({ ok: false })
    })
    expect(await fetchNowPlaying(FINNRADIO_PAGE, fetchMock as unknown as typeof fetch)).toBeNull()
  })
})

describe('station text clean-up', () => {
  it('decodes numeric, hex and named entities and leaves unknown ones', () => {
    expect(decodeHtmlEntities('Star&#039;s &#x2019; &amp; &hellip; &bogus;')).toBe(
      "Star's \u2019 & \u2026 &bogus;",
    )
  })

  it('keeps apostrophes inside an ICY stream title', () => {
    expect(icyStreamTitle("StreamTitle='Guns N' Roses - Don't Cry';StreamUrl='';")).toBe(
      "Guns N' Roses - Don't Cry",
    )
    expect(icyStreamTitle("StreamTitle='';")).toBeNull()
  })

  it('reads ICY metadata as UTF-8, falling back to Latin-1', () => {
    expect(decodeIcyMetadata(new TextEncoder().encode('Kärpänen'))).toBe('Kärpänen')
    expect(decodeIcyMetadata(new Uint8Array([0x4b, 0xe4, 0x72]))).toBe('Kär')
  })
})
