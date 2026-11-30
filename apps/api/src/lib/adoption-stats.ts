// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import type { AdminAdoptionStats } from '@tahti/shared'

const DAY_MS = 24 * 60 * 60 * 1000
const ACTIVATION_WINDOW_MS = 7 * DAY_MS

const UPLOAD_SOURCE = 'UPLOAD' as const

export function startOfUtcDay(date: Date): Date {
  const d = new Date(date)
  d.setUTCHours(0, 0, 0, 0)
  return d
}

export function dailySeries(
  timestamps: Date[],
  days: number,
  now: Date,
): { date: string; count: number }[] {
  const first = startOfUtcDay(now)
  first.setUTCDate(first.getUTCDate() - (days - 1))
  const counts = new Map<string, number>()
  for (const at of timestamps) {
    const key = at.toISOString().slice(0, 10)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return Array.from({ length: days }, (_, i) => {
    const d = new Date(first)
    d.setUTCDate(d.getUTCDate() + i)
    const key = d.toISOString().slice(0, 10)
    return { date: key, count: counts.get(key) ?? 0 }
  })
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

export function rate(part: number, whole: number): number | null {
  return whole > 0 ? part / whole : null
}

export async function collectAdoptionStats(
  prisma: PrismaClient,
  options: { days: number; now?: Date },
): Promise<AdminAdoptionStats> {
  const now = options.now ?? new Date()
  const days = options.days
  const periodStart = startOfUtcDay(new Date(now.getTime() - (days - 1) * DAY_MS))
  const previousPeriodStart = new Date(periodStart.getTime() - days * DAY_MS)
  const weekStart = new Date(now.getTime() - 7 * DAY_MS)
  const previousWeekStart = new Date(now.getTime() - 14 * DAY_MS)

  const liveUser = { deletedAt: null }
  const uploadedSound = { source: UPLOAD_SOURCE }
  const between = (from: Date, to?: Date) => ({ gte: from, ...(to ? { lt: to } : {}) })

  const [
    usersTotal,
    usersWeek,
    usersPreviousWeek,
    usersPreviousPeriod,
    periodUsers,
    soundsTotal,
    soundsWeek,
    soundsPreviousWeek,
    soundsPreviousPeriod,
    periodSounds,
    listensWeek,
    listensPreviousWeek,
  ] = await Promise.all([
    prisma.user.count({ where: liveUser }),
    prisma.user.count({ where: { ...liveUser, createdAt: between(weekStart) } }),
    prisma.user.count({
      where: { ...liveUser, createdAt: between(previousWeekStart, weekStart) },
    }),
    prisma.user.count({
      where: { ...liveUser, createdAt: between(previousPeriodStart, periodStart) },
    }),
    prisma.user.findMany({
      where: { ...liveUser, createdAt: between(periodStart) },
      select: {
        id: true,
        createdAt: true,
        emailVerifiedAt: true,
        channel: { select: { id: true } },
      },
    }),
    prisma.sound.count({ where: uploadedSound }),
    prisma.sound.count({ where: { ...uploadedSound, createdAt: between(weekStart) } }),
    prisma.sound.count({
      where: { ...uploadedSound, createdAt: between(previousWeekStart, weekStart) },
    }),
    prisma.sound.count({
      where: { ...uploadedSound, createdAt: between(previousPeriodStart, periodStart) },
    }),
    prisma.sound.findMany({
      where: { ...uploadedSound, createdAt: between(periodStart) },
      select: { channelId: true, createdAt: true, isPublic: true, status: true },
    }),
    prisma.listenEvent.count({ where: { playedAt: between(weekStart) } }),
    prisma.listenEvent.count({ where: { playedAt: between(previousWeekStart, weekStart) } }),
  ])

  const uploadsByChannel = new Map<string, number>()
  for (const sound of periodSounds) {
    uploadsByChannel.set(sound.channelId, (uploadsByChannel.get(sound.channelId) ?? 0) + 1)
  }
  const activeChannelIds = [...uploadsByChannel.keys()]
  const earlierUploaders =
    activeChannelIds.length === 0
      ? []
      : await prisma.sound.findMany({
          where: {
            ...uploadedSound,
            channelId: { in: activeChannelIds },
            createdAt: { lt: periodStart },
          },
          select: { channelId: true },
          distinct: ['channelId'],
        })
  const earlierSet = new Set(earlierUploaders.map((s) => s.channelId))

  const cohortChannelIds = periodUsers.flatMap((u) => (u.channel ? [u.channel.id] : []))
  const cohortSounds =
    cohortChannelIds.length === 0
      ? []
      : await prisma.sound.findMany({
          where: { ...uploadedSound, channelId: { in: cohortChannelIds } },
          select: { channelId: true, createdAt: true, isPublic: true, status: true },
        })
  const cohortByChannel = new Map<string, typeof cohortSounds>()
  for (const sound of cohortSounds) {
    const list = cohortByChannel.get(sound.channelId) ?? []
    list.push(sound)
    cohortByChannel.set(sound.channelId, list)
  }

  let uploadedInCohort = 0
  let publishedInCohort = 0
  const hoursToFirstUpload: number[] = []
  for (const user of periodUsers) {
    const sounds = user.channel ? (cohortByChannel.get(user.channel.id) ?? []) : []
    if (sounds.length === 0) continue
    uploadedInCohort += 1
    if (sounds.some((s) => s.isPublic && s.status === 'READY')) publishedInCohort += 1
    const first = Math.min(...sounds.map((s) => s.createdAt.getTime()))
    hoursToFirstUpload.push(Math.max(0, first - user.createdAt.getTime()) / (60 * 60 * 1000))
  }

  const activationEnd = new Date(now.getTime() - ACTIVATION_WINDOW_MS)
  const activationStart = new Date(activationEnd.getTime() - days * DAY_MS)
  const activationUsers = await prisma.user.findMany({
    where: { ...liveUser, createdAt: { gte: activationStart, lt: activationEnd } },
    select: { createdAt: true, channel: { select: { id: true } } },
  })
  const activationChannelIds = activationUsers.flatMap((u) => (u.channel ? [u.channel.id] : []))
  const activationSounds =
    activationChannelIds.length === 0
      ? []
      : await prisma.sound.findMany({
          where: { ...uploadedSound, channelId: { in: activationChannelIds } },
          select: { channelId: true, createdAt: true },
        })
  const firstUploadByChannel = new Map<string, number>()
  for (const sound of activationSounds) {
    const at = sound.createdAt.getTime()
    const known = firstUploadByChannel.get(sound.channelId)
    if (known === undefined || at < known) firstUploadByChannel.set(sound.channelId, at)
  }
  const activatedWithin7d = activationUsers.filter((user) => {
    const first = user.channel ? firstUploadByChannel.get(user.channel.id) : undefined
    return first !== undefined && first - user.createdAt.getTime() <= ACTIVATION_WINDOW_MS
  }).length

  const verified = periodUsers.filter((u) => u.emailVerifiedAt).length
  const medianHours = median(hoursToFirstUpload)

  return {
    days,
    registrations: {
      total: usersTotal,
      last7d: usersWeek,
      previous7d: usersPreviousWeek,
      period: periodUsers.length,
      previousPeriod: usersPreviousPeriod,
      series: dailySeries(
        periodUsers.map((u) => u.createdAt),
        days,
        now,
      ),
    },
    uploads: {
      total: soundsTotal,
      last7d: soundsWeek,
      previous7d: soundsPreviousWeek,
      period: periodSounds.length,
      previousPeriod: soundsPreviousPeriod,
      series: dailySeries(
        periodSounds.map((s) => s.createdAt),
        days,
        now,
      ),
      privateInPeriod: periodSounds.filter((s) => !s.isPublic).length,
      failedInPeriod: periodSounds.filter((s) => s.status === 'ERROR').length,
    },
    uploaders: {
      activeInPeriod: uploadsByChannel.size,
      newInPeriod: activeChannelIds.filter((id) => !earlierSet.has(id)).length,
      repeatInPeriod: [...uploadsByChannel.values()].filter((n) => n >= 2).length,
    },
    funnel: {
      registered: periodUsers.length,
      verified,
      uploaded: uploadedInCohort,
      published: publishedInCohort,
    },
    activation: {
      cohortSize: activationUsers.length,
      uploadedWithin7d: activatedWithin7d,
      rate: rate(activatedWithin7d, activationUsers.length),
      medianHoursToFirstUpload: medianHours === null ? null : Math.round(medianHours * 10) / 10,
    },
    verificationRate: rate(verified, periodUsers.length),
    listens: { last7d: listensWeek, previous7d: listensPreviousWeek },
  }
}
