// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import {
  fetchProgrammeGuide,
  hasProgrammeGuide,
  helsinkiWallClockToIso,
  parseRadioHelsinkiGuide,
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
    expect(hasProgrammeGuide('https://www.rayo.fi/nrj')).toBe(false)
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
    expect(await fetchProgrammeGuide('https://www.rayo.fi/nrj', fake)).toEqual([])
  })
})
