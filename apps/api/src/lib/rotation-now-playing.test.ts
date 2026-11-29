// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import { findNowPlayingRotationIndex } from './rotation-now-playing.js'

const items = [
  { sound: { id: 's1', title: 'Intro' } },
  { sound: { id: 's2', title: 'Same Name' } },
  { sound: { id: 's3', title: 'Same Name' } },
]

describe('findNowPlayingRotationIndex', () => {
  it('matches by sound id even when another entry shares the title', () => {
    expect(findNowPlayingRotationIndex(items, { soundId: 's3', title: 'Same Name' })).toBe(2)
  })

  it('falls back to the title when no sound id was recorded', () => {
    expect(findNowPlayingRotationIndex(items, { soundId: null, title: 'Intro' })).toBe(0)
  })

  it('falls back to the title when the recorded sound left the rotation', () => {
    expect(findNowPlayingRotationIndex(items, { soundId: 'gone', title: 'Same Name' })).toBe(1)
  })

  it('returns -1 when nothing matches', () => {
    expect(findNowPlayingRotationIndex(items, { soundId: null, title: null })).toBe(-1)
    expect(findNowPlayingRotationIndex(items, { soundId: 'gone', title: 'Unknown' })).toBe(-1)
  })
})
