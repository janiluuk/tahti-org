// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import { dailySeries, median, rate } from './adoption-stats.js'

describe('adoption stats helpers', () => {
  it('fills every day of the window, oldest first, including empty days', () => {
    const now = new Date('2026-11-30T15:00:00Z')
    const series = dailySeries(
      [
        new Date('2026-11-30T01:00:00Z'),
        new Date('2026-11-30T23:00:00Z'),
        new Date('2026-11-28T12:00:00Z'),
        new Date('2026-11-01T00:00:00Z'),
      ],
      3,
      now,
    )
    expect(series).toEqual([
      { date: '2026-11-28', count: 1 },
      { date: '2026-11-29', count: 0 },
      { date: '2026-11-30', count: 2 },
    ])
  })

  it('takes the median of odd and even samples, and none for an empty set', () => {
    expect(median([])).toBeNull()
    expect(median([5, 1, 3])).toBe(3)
    expect(median([4, 1, 2, 3])).toBe(2.5)
  })

  it('has no rate over an empty cohort', () => {
    expect(rate(0, 0)).toBeNull()
    expect(rate(1, 4)).toBe(0.25)
  })
})
