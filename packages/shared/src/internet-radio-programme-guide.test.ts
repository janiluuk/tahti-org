// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  fetchProgrammeGuide,
  hasProgrammeGuide,
  helsinkiWallClockToIso,
  parseBauerSchedule,
  parseNelonenGuide,
  parseRadioHelsinkiGuide,
  parseYleTeletextGuide,
} from './internet-radio-programme-guide.js'

const FEED = JSON.stringify({
  programs: {
    current: { program_title: 'Yömusiikkia' },
    next: [
      {
        program_title: 'Iltapäivä',
        begin: '2026-12-14 14:00:00',
        end: '2026-12-14 16:00:00',
        program_url: 'https://www.radiohelsinki.fi/ohjelma/iltapaiva/',
      },
      {
        program_title: 'Radio Helsingin aa­mut &amp; uutiset',
        begin: '2026-12-14 07:00:00',
        end: '2026-12-14 10:00:00',
        program_url: '',
      },
      { program_title: 'Done', begin: '2026-12-13 07:00:00', end: '2026-12-13 08:00:00' },
      { program_title: '', begin: '2026-12-14 18:00:00' },
    ],
  },
})

describe('programme guide', () => {
  it('turns Helsinki wall-clock times into instants across DST', () => {
    expect(helsinkiWallClockToIso('2026-12-14 07:00:00')).toBe('2026-12-14T05:00:00.000Z')
    expect(helsinkiWallClockToIso('2026-07-01 07:00')).toBe('2026-07-01T04:00:00.000Z')
    expect(helsinkiWallClockToIso('tomorrow')).toBeNull()
  })

  it("reads Radio Helsinki's next shows, soonest first, skipping past and nameless ones", () => {
    const airings = parseRadioHelsinkiGuide(FEED, new Date('2026-12-14T03:00:00Z'))
    expect(airings).toEqual([
      {
        title: 'Radio Helsingin aamut & uutiset',
        startsAt: '2026-12-14T05:00:00.000Z',
        endsAt: '2026-12-14T08:00:00.000Z',
        url: null,
      },
      {
        title: 'Iltapäivä',
        startsAt: '2026-12-14T12:00:00.000Z',
        endsAt: '2026-12-14T14:00:00.000Z',
        url: 'https://www.radiohelsinki.fi/ohjelma/iltapaiva/',
      },
    ])
    expect(parseRadioHelsinkiGuide('not json')).toEqual([])
  })

  it('only knows stations with a schedule feed', async () => {
    expect(hasProgrammeGuide('https://www.radiohelsinki.fi/ohjelmakartta/')).toBe(true)
    expect(hasProgrammeGuide('https://www.rayo.fi/nrj')).toBe(true)
    expect(hasProgrammeGuide('https://www.rayo.fi/some-other-station')).toBe(false)
    expect(hasProgrammeGuide('https://www.supla.fi/suomipop')).toBe(true)
    expect(hasProgrammeGuide('https://www.radiorock.fi/')).toBe(true)
    expect(hasProgrammeGuide('https://example.com/radio')).toBe(false)
    const calls: string[] = []
    const fake = (async (url: string) => {
      calls.push(url)
      return new Response(FEED)
    }) as unknown as typeof fetch
    const airings = await fetchProgrammeGuide(
      'https://www.radiohelsinki.fi/',
      fake,
      new Date('2026-12-14T03:00:00Z'),
    )
    expect(airings).toHaveLength(2)
    expect(calls[0]).toMatch(/djonline\.js\?dt=\d+$/)
    expect(await fetchProgrammeGuide('https://example.com/radio', fake)).toEqual([])
  })

  it("reads a Bauer station's schedule, skipping placeholders, past shows and repeats", () => {
    const body = JSON.stringify({
      '2026-12-14': [
        {
          episodeid: 1,
          start: '2026-12-14T00:00:00+02:00',
          title: 'HIT MUSIC ONLY',
          duration: 25200,
        },
        {
          episodeid: 2,
          start: '2026-12-14T14:00:00+02:00',
          title: 'NRJ ILTAPÄIVÄ',
          duration: 14400,
        },
        { episodeid: 3, start: '2026-12-14T18:00:00+02:00', title: 'Ilta &amp; yö', duration: 0 },
        { episodeid: 0, start: '2026-12-14 20:00:00', title: 'Non stop music', duration: 86400 },
        { episodeid: 4, start: '2026-12-14T22:00:00', title: 'No offset', duration: 3600 },
      ],
      '2026-12-15': [
        { episodeid: 3, start: '2026-12-14T18:00:00+02:00', title: 'Ilta &amp; yö', duration: 0 },
        { episodeid: 5, start: '2026-12-15T07:00:00+02:00', title: 'NRJ AAMU', duration: 10800 },
      ],
    })
    expect(parseBauerSchedule(body, new Date('2026-12-14T13:00:00Z'))).toEqual([
      {
        title: 'NRJ ILTAPÄIVÄ',
        startsAt: '2026-12-14T12:00:00.000Z',
        endsAt: '2026-12-14T16:00:00.000Z',
        url: null,
      },
      { title: 'Ilta & yö', startsAt: '2026-12-14T16:00:00.000Z', endsAt: null, url: null },
      {
        title: 'NRJ AAMU',
        startsAt: '2026-12-15T05:00:00.000Z',
        endsAt: '2026-12-15T08:00:00.000Z',
        url: null,
      },
    ])
    expect(parseBauerSchedule('[]')).toEqual([])
    expect(parseBauerSchedule('nope')).toEqual([])
  })

  it('asks Planet Radio for today through the day after tomorrow in Helsinki', async () => {
    const calls: string[] = []
    const fake = (async (url: string) => {
      calls.push(url)
      return new Response('{}')
    }) as unknown as typeof fetch
    await fetchProgrammeGuide('https://rayo.fi/radio-nova', fake, new Date('2026-12-14T22:30:00Z'))
    expect(calls).toEqual([
      'https://listenapi.planetradio.co.uk/api9.2/schedule/nfi/2026-12-15/2026-12-17',
    ])
  })

  it("reads the schedule Supla's radio page renders, skipping past shows and repeated slots", () => {
    const payload = JSON.stringify({
      type: 'radio_overview',
      schedule: [
        { title: 'Aamu', start_time: '2026-12-14T05:00:00Z', end_time: '2026-12-14T09:00:00Z' },
        {
          title: 'Radio Rockin Iltapäivä',
          start_time: '2026-12-14T12:00:00Z',
          end_time: '2026-12-14T16:00:00Z',
        },
        {
          title: 'Radio Rockin iltavuoro',
          start_time: '2026-12-14T16:00:00Z',
          end_time: '2026-12-14T19:00:00Z',
        },
        {
          title: 'Radio Rockin Iltavuoro',
          start_time: '2026-12-14T16:00:00Z',
          end_time: '2026-12-14T19:00:00Z',
        },
        { title: '', start_time: '2026-12-14T19:00:00Z' },
      ],
      playlist: [],
    })
    const html = `<script>self.__next_f.push([1,${JSON.stringify(payload)}])</script>`
    expect(parseNelonenGuide(html, new Date('2026-12-14T13:00:00Z'))).toEqual([
      {
        title: 'Radio Rockin Iltapäivä',
        startsAt: '2026-12-14T12:00:00.000Z',
        endsAt: '2026-12-14T16:00:00.000Z',
        url: null,
      },
      {
        title: 'Radio Rockin iltavuoro',
        startsAt: '2026-12-14T16:00:00.000Z',
        endsAt: '2026-12-14T19:00:00.000Z',
        url: null,
      },
    ])
    expect(parseNelonenGuide('<html></html>')).toEqual([])
  })

  describe('Yle Teksti-TV', () => {
    const line = (Text: string) => ({ Text })
    const page = (...subpages: string[][]) =>
      JSON.stringify({
        teletext: {
          page: {
            number: '341',
            subpage: subpages.map((lines) => ({
              content: [
                { type: 'text', line: lines.map(line) },
                { type: 'all', line: [line('{Yellow}ignored 99.99 row')] },
              ],
            })),
          },
        },
      })
    const YLEX = page(
      [
        '                                    1/2 ',
        '   YleX              Maanantai 14.12.   ',
        ' 20.00 YleX Vaihtoehto: Raine Laaksonen ',
        ' 22.00 YleX Aamu: Parhaat palat >346    ',
        '        Tiistai 15.12.                  ',
        ' 06.00 YleX Aamu: Aikku ja Mellu        ',
        ' 10.00 Uuden musiikin X: Sonny Kylä-    ',
        '       Liuhala                          ',
        '       Lisätietoja sivuilla 344-348     ',
      ],
      ['   YleX              Tiistai 15.12.     ', ' 13.00 YleX Iltapäivä: Imppu ja Linne   '],
    )

    afterEach(() => {
      vi.unstubAllEnvs()
    })

    it('reads the day headings, joins wrapped titles and ends each show at the next', () => {
      expect(parseYleTeletextGuide(YLEX, new Date('2026-12-14T19:30:00Z'))).toEqual([
        {
          title: 'YleX Vaihtoehto: Raine Laaksonen',
          startsAt: '2026-12-14T18:00:00.000Z',
          endsAt: '2026-12-14T20:00:00.000Z',
          url: null,
        },
        {
          title: 'YleX Aamu: Parhaat palat',
          startsAt: '2026-12-14T20:00:00.000Z',
          endsAt: '2026-12-15T04:00:00.000Z',
          url: null,
        },
        {
          title: 'YleX Aamu: Aikku ja Mellu',
          startsAt: '2026-12-15T04:00:00.000Z',
          endsAt: '2026-12-15T08:00:00.000Z',
          url: null,
        },
        {
          title: 'Uuden musiikin X: Sonny Kylä-Liuhala',
          startsAt: '2026-12-15T08:00:00.000Z',
          endsAt: '2026-12-15T11:00:00.000Z',
          url: null,
        },
        {
          title: 'YleX Iltapäivä: Imppu ja Linne',
          startsAt: '2026-12-15T11:00:00.000Z',
          endsAt: null,
          url: null,
        },
      ])
      expect(parseYleTeletextGuide('not json')).toEqual([])
    })

    it('puts a January heading seen in December into next year', () => {
      const body = page(['   YleX              Perjantai 1.1.     ', ' 06.00 Uusi vuosi'])
      expect(parseYleTeletextGuide(body, new Date('2026-12-31T12:00:00Z'))[0]?.startsAt).toBe(
        '2027-01-01T04:00:00.000Z',
      )
    })

    it('asks Teksti-TV for the station page only when the Yle key is set', async () => {
      expect(hasProgrammeGuide('https://areena.yle.fi/audio/ohjelmat/yle-x')).toBe(false)
      vi.stubEnv('YLE_AREENA_APP_ID', 'id')
      vi.stubEnv('YLE_AREENA_APP_KEY', 'key')
      expect(hasProgrammeGuide('https://areena.yle.fi/audio/ohjelmat/yle-x')).toBe(true)
      expect(hasProgrammeGuide('https://areena.yle.fi/audio/ohjelmat/yle-radio-suomi')).toBe(true)
      expect(hasProgrammeGuide('https://areena.yle.fi/audio/ohjelmat/yle-vega')).toBe(false)
      const requested: string[] = []
      const fake = (async (url: string) => {
        requested.push(url)
        return new Response(YLEX)
      }) as unknown as typeof fetch
      const airings = await fetchProgrammeGuide(
        'https://areena.yle.fi/audio/ohjelmat/yle-x',
        fake,
        new Date('2026-12-15T09:00:00Z'),
      )
      expect(requested).toEqual([
        'https://external.api.yle.fi/v1/teletext/pages/341.json?app_id=id&app_key=key',
      ])
      expect(airings.map((airing) => airing.title)).toEqual([
        'Uuden musiikin X: Sonny Kylä-Liuhala',
        'YleX Iltapäivä: Imppu ja Linne',
      ])
    })
  })
})
