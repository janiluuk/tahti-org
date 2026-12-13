// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>
import { describe, expect, it } from 'vitest'

import {
  activeSlot,
  helsinkiWeekMinute,
  isValidSlot,
  upcomingSlots,
} from './radio-show-schedule.js'

const friday20 = { dayOfWeek: 4, startMinute: 20 * 60, durationMinutes: 120 }
const sundayLate = { dayOfWeek: 6, startMinute: 23 * 60, durationMinutes: 120 }

describe('radio show schedule', () => {
  it('reads Helsinki wall-clock time in winter and summer', () => {
    expect(helsinkiWeekMinute(new Date('2026-12-18T18:30:00Z')).minute).toBe(
      4 * 1440 + 20 * 60 + 30,
    )
    expect(helsinkiWeekMinute(new Date('2026-06-19T17:30:00Z')).minute).toBe(
      4 * 1440 + 20 * 60 + 30,
    )
  })

  it('finds the slot on air and when it started', () => {
    const on = activeSlot([friday20], new Date('2026-12-18T19:15:30Z'))
    expect(on?.startedAt.toISOString()).toBe('2026-12-18T18:00:00.000Z')
    expect(on?.endsAt.toISOString()).toBe('2026-12-18T20:00:00.000Z')
    expect(activeSlot([friday20], new Date('2026-12-18T20:00:00Z'))).toBeNull()
  })

  it('carries a Sunday night slot into Monday', () => {
    const on = activeSlot([sundayLate], new Date('2026-12-20T22:30:00Z'))
    expect(on?.startedAt.toISOString()).toBe('2026-12-20T21:00:00.000Z')
  })

  it('lists the next airings soonest first', () => {
    const next = upcomingSlots([friday20, sundayLate], new Date('2026-12-14T10:00:00Z'), 2)
    expect(next.map((n) => n.startsAt.toISOString())).toEqual([
      '2026-12-18T18:00:00.000Z',
      '2026-12-20T21:00:00.000Z',
    ])
  })

  it('rejects slots outside the week or too short', () => {
    expect(isValidSlot(friday20)).toBe(true)
    expect(isValidSlot({ dayOfWeek: 7, startMinute: 0, durationMinutes: 60 })).toBe(false)
    expect(isValidSlot({ dayOfWeek: 1, startMinute: 0, durationMinutes: 5 })).toBe(false)
  })
})
