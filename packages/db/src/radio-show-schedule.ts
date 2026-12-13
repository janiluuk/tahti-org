// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

export const RADIO_SHOW_TIME_ZONE = 'Europe/Helsinki'
const WEEK_MINUTES = 7 * 24 * 60

export type RadioShowSlotTime = {
  dayOfWeek: number
  startMinute: number
  durationMinutes: number
}

const WEEKDAYS: Record<string, number> = {
  Mon: 0,
  Tue: 1,
  Wed: 2,
  Thu: 3,
  Fri: 4,
  Sat: 5,
  Sun: 6,
}

const formatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: RADIO_SHOW_TIME_ZONE,
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

/** Minute of the Helsinki week (Monday 00:00 = 0) and seconds into it. */
export function helsinkiWeekMinute(at: Date): { minute: number; second: number } {
  const parts = Object.fromEntries(formatter.formatToParts(at).map((p) => [p.type, p.value]))
  const day = WEEKDAYS[parts.weekday ?? 'Mon'] ?? 0
  const minute = day * 24 * 60 + Number(parts.hour) * 60 + Number(parts.minute)
  return { minute, second: Number(parts.second) }
}

function slotStart(slot: RadioShowSlotTime): number {
  return slot.dayOfWeek * 24 * 60 + slot.startMinute
}

export function isValidSlot(slot: RadioShowSlotTime): boolean {
  return (
    Number.isInteger(slot.dayOfWeek) &&
    slot.dayOfWeek >= 0 &&
    slot.dayOfWeek <= 6 &&
    Number.isInteger(slot.startMinute) &&
    slot.startMinute >= 0 &&
    slot.startMinute < 24 * 60 &&
    Number.isInteger(slot.durationMinutes) &&
    slot.durationMinutes >= 15 &&
    slot.durationMinutes <= 12 * 60
  )
}

/** The slot on air at `at`, with when it started; slots may run past
 * midnight and past Sunday into Monday. */
export function activeSlot<T extends RadioShowSlotTime>(
  slots: readonly T[],
  at: Date,
): { slot: T; startedAt: Date; endsAt: Date } | null {
  const { minute, second } = helsinkiWeekMinute(at)
  for (const slot of slots) {
    const since = (minute - slotStart(slot) + WEEK_MINUTES) % WEEK_MINUTES
    if (since < slot.durationMinutes) {
      const startedAt = new Date(at.getTime() - (since * 60 + second) * 1000)
      startedAt.setUTCMilliseconds(0)
      return {
        slot,
        startedAt,
        endsAt: new Date(startedAt.getTime() + slot.durationMinutes * 60_000),
      }
    }
  }
  return null
}

/** The next `limit` airings across `slots`, soonest first, within a week. */
export function upcomingSlots<T extends RadioShowSlotTime>(
  slots: readonly T[],
  at: Date,
  limit = 5,
): Array<{ slot: T; startsAt: Date; endsAt: Date }> {
  const { minute, second } = helsinkiWeekMinute(at)
  return slots
    .map((slot) => {
      const ahead = (slotStart(slot) - minute + WEEK_MINUTES) % WEEK_MINUTES || WEEK_MINUTES
      const startsAt = new Date(at.getTime() + (ahead * 60 - second) * 1000)
      startsAt.setUTCMilliseconds(0)
      return {
        slot,
        startsAt,
        endsAt: new Date(startsAt.getTime() + slot.durationMinutes * 60_000),
      }
    })
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
    .slice(0, limit)
}
