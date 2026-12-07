// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import {
  aiDjBreakEvery,
  aiDjM3uTitle,
  buildAiDjSegmentMessages,
  cleanTrackTitle,
  disallowedLinks,
  extractJsonObject,
  guessMusicEvent,
  isAiDjTitle,
  isGenericBio,
  parseAiDjFactCheck,
  parseAiDjText,
  spliceAiDjSegments,
  spokenTahtiLink,
} from './ai-dj.js'

describe('cleanTrackTitle', () => {
  it('drops artist, release and track number from imported titles', () => {
    expect(
      cleanTrackTitle('Yani & Ho - Mute8 LP - 07 - Atmos', {
        artistName: 'Yani & Ho',
        releaseTitle: 'Mute8 LP',
      }),
    ).toBe('Atmos')
  })

  it('keeps a plain title and a title whose dash is part of the name', () => {
    expect(cleanTrackTitle('Atmos')).toBe('Atmos')
    expect(cleanTrackTitle('Night - Day', { artistName: 'Someone' })).toBe('Night - Day')
  })

  it('drops a leading track number', () => {
    expect(cleanTrackTitle('03. Harbour Lights')).toBe('Harbour Lights')
    expect(cleanTrackTitle('Yani & Ho - Mute8 LP - 07 - Atmos')).toBe('Atmos')
  })
})

describe('isGenericBio', () => {
  it('treats empty and boilerplate bios as nothing to say', () => {
    expect(isGenericBio(null)).toBe(true)
    expect(isGenericBio('Independent artist based in Finland')).toBe(true)
    expect(isGenericBio('DJ from Helsinki')).toBe(true)
  })

  it('accepts a real bio', () => {
    expect(
      isGenericBio(
        'Started making ambient tapes in a Lapland cabin in 2009 and has played every Flow since 2015.',
      ),
    ).toBe(false)
  })
})

describe('link guard', () => {
  it('speaks paths the way the DJ should say them', () => {
    expect(spokenTahtiLink('/u/yaniho')).toBe('tahti dot live slash u slash yaniho')
    expect(spokenTahtiLink('https://tahti.live/join')).toBe('tahti dot live slash join')
  })

  it('allows links from the facts and the bare site', () => {
    expect(
      disallowedLinks('Find Yani at tahti dot live slash u slash yaniho, or just tahti.live.', [
        '/u/yaniho',
      ]),
    ).toEqual([])
  })

  it('rejects invented paths, written or spoken', () => {
    expect(disallowedLinks('More at tahti dot live slash releases.', ['/u/yaniho'])).toEqual([
      'releases',
    ])
    expect(disallowedLinks('See tahti.live/tahtiradio', ['/u/yaniho'])).toEqual(['tahtiradio'])
  })
})

describe('model replies', () => {
  it('pulls JSON out of fences and think blocks', () => {
    expect(extractJsonObject('<think>hmm</think>```json\n{"text": "Hi {there}"}\n```')).toEqual({
      text: 'Hi {there}',
    })
    expect(extractJsonObject('no json here')).toBeNull()
  })

  it('reads the script and the fact check', () => {
    expect(parseAiDjText('{"text": " Up next: Atmos. "}')).toBe('Up next: Atmos.')
    expect(parseAiDjText('{"text": ""}')).toBeNull()
    expect(parseAiDjFactCheck('{"unsupported": []}')).toEqual([])
    expect(parseAiDjFactCheck('{"unsupported": ["both sold out"]}')).toEqual(['both sold out'])
    expect(parseAiDjFactCheck('{}')).toBeNull()
  })
})

describe('prompts', () => {
  it('passes the facts and only the allowed spoken links', () => {
    const messages = buildAiDjSegmentMessages({
      language: 'en',
      template: 'Introduce it ({artistLink}). Facts: {facts}',
      tone: 'Warm',
      facts: { title: 'Atmos', artist: 'Yani & Ho' },
      allowedLinks: ['/u/yaniho'],
      stationName: 'Tahti Radio',
    })
    expect(messages[0]!.content).toContain('tahti dot live slash u slash yaniho')
    expect(messages[1]!.content).toContain('"title":"Atmos"')
    expect(messages[1]!.content).toContain('(tahti dot live slash u slash yaniho)')
  })
})

describe('labels and pacing', () => {
  it('labels every AI clip title', () => {
    expect(aiDjM3uTitle('STATION_ID')).toBe('AI DJ · Station ID')
    expect(isAiDjTitle('AI DJ · Track intro')).toBe(true)
    expect(isAiDjTitle('AI DJ Shadow - Organ Donor')).toBe(false)
  })

  it('spaces breaks by chattiness', () => {
    expect(aiDjBreakEvery(0)).toBe(8)
    expect(aiDjBreakEvery(1)).toBe(4)
    expect(aiDjBreakEvery(2)).toBe(2)
  })

  it('keeps obvious non-music listings out of the shows segment', () => {
    expect(guessMusicEvent('Leikkipuiston kesäohjelma')).toBe(false)
    expect(guessMusicEvent('Jazz-konsertti Savoyssa')).toBe(true)
    expect(guessMusicEvent('Illanvietto')).toBeNull()
  })
})

describe('spliceAiDjSegments', () => {
  const track = (id: string) => ({ id, title: id, playbackKey: `${id}.mp3`, durationSec: 200 })
  const seg = (
    id: string,
    kind: 'TRACK_INTRO' | 'STATION_ID',
    targetSoundId: string | null = null,
  ) => ({
    id,
    kind,
    playbackKey: `ai/${id}.mp3`,
    durationSec: 8,
    targetSoundId,
  })

  it('spaces breaks, prefers the intro for that track and airs each segment once', () => {
    const rows = ['a', 'b', 'c', 'd', 'e'].map(track)
    const out = spliceAiDjSegments(
      rows,
      new Set(rows.map((r) => r.id)),
      [seg('s1', 'STATION_ID'), seg('i1', 'TRACK_INTRO', 'c'), seg('s2', 'STATION_ID')],
      2,
    )
    expect(out.map((r) => r.id)).toEqual([
      'ai-dj:s1',
      'a',
      'b',
      'ai-dj:i1',
      'c',
      'd',
      'ai-dj:s2',
      'e',
    ])
    expect(out[0]!.title).toBe('AI DJ · Station ID')
  })

  it('does not count human clips as tracks', () => {
    const rows = [track('a'), { ...track('clip'), title: 'Hello' }, track('b')]
    const out = spliceAiDjSegments(
      rows,
      new Set(['a', 'b']),
      [seg('s1', 'STATION_ID'), seg('s2', 'STATION_ID')],
      2,
    )
    expect(out.map((r) => r.id)).toEqual(['ai-dj:s1', 'a', 'clip', 'b'])
  })
})
