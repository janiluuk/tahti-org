// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import { interleaveArtists, pickAcrossArtists } from './varied-picks.js'

const rows = [
  { id: 'a1', channelId: 'a' },
  { id: 'a2', channelId: 'a' },
  { id: 'a3', channelId: 'a' },
  { id: 'b1', channelId: 'b' },
  { id: 'c1', channelId: 'c' },
  { id: 'b2', channelId: 'b' },
]

describe('pickAcrossArtists', () => {
  it('takes one track per artist in candidate order', () => {
    expect(pickAcrossArtists(rows, 10).map((row) => row.id)).toEqual(['a1', 'b1', 'c1'])
  })

  it('stops at the limit', () => {
    expect(pickAcrossArtists(rows, 2).map((row) => row.id)).toEqual(['a1', 'b1'])
  })

  it('leaves out excluded artists', () => {
    expect(pickAcrossArtists(rows, 10, { excludedChannelIds: ['a'] }).map((row) => row.id)).toEqual(
      ['b1', 'c1'],
    )
  })

  it('allows more per artist when asked', () => {
    expect(pickAcrossArtists(rows, 10, { perArtist: 2 }).map((row) => row.id)).toEqual([
      'a1',
      'a2',
      'b1',
      'c1',
      'b2',
    ])
  })
})

describe('interleaveArtists', () => {
  it('alternates artists and keeps every row', () => {
    expect(interleaveArtists(rows).map((row) => row.id)).toEqual([
      'a1',
      'b1',
      'c1',
      'a2',
      'b2',
      'a3',
    ])
  })

  it('returns an empty list for no rows', () => {
    expect(interleaveArtists([])).toEqual([])
  })
})
