// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

// PLAT-064: aggregate listener geography from downloads, web player listen
// sessions (non-bot) and the Redis HLS geo hashes, for one channel or the
// whole platform.

import type { PrismaClient } from '@tahti/db'
import type { ListenerGeoPoint } from '@tahti/shared'
import { countryDisplayName } from './geoip.js'
import {
  fetchAllHlsListenersByCountry,
  fetchMeasuredHlsListenersByCountry,
} from './hls-listener-geo.js'

function utcDaysBack(n: number): string[] {
  const days: string[] = []
  for (let i = 0; i < n; i++) {
    const d = new Date()
    d.setUTCDate(d.getUTCDate() - i)
    days.push(d.toISOString().slice(0, 10))
  }
  return days
}

export type ListenerGeoPeriod = '7d' | '30d' | 'all'

export async function buildListenerGeo(
  prisma: PrismaClient,
  userId: string,
  period: ListenerGeoPeriod,
): Promise<ListenerGeoPoint[]> {
  const channel = await prisma.channel.findUnique({
    where: { userId },
    select: { id: true, slug: true },
  })
  if (!channel) return []
  return buildGeo(prisma, channel, period)
}

export function buildPlatformListenerGeo(
  prisma: PrismaClient,
  period: ListenerGeoPeriod,
): Promise<ListenerGeoPoint[]> {
  return buildGeo(prisma, null, period)
}

async function buildGeo(
  prisma: PrismaClient,
  channel: { id: string; slug: string } | null,
  period: ListenerGeoPeriod,
): Promise<ListenerGeoPoint[]> {
  const sinceDate =
    period === 'all' ? undefined : new Date(Date.now() - (period === '7d' ? 7 : 30) * 86_400_000)
  const channelWhere = channel ? { channelId: channel.id } : {}

  const [downloads, listens] = await Promise.all([
    prisma.download.groupBy({
      by: ['countryCode'],
      where: {
        ...channelWhere,
        countryCode: { not: null },
        ...(sinceDate ? { createdAt: { gte: sinceDate } } : {}),
      },
      _count: { countryCode: true },
    }),
    prisma.listenSession.groupBy({
      by: ['countryCode'],
      where: {
        ...channelWhere,
        isBot: false,
        countryCode: { not: null },
        ...(sinceDate ? { startedAt: { gte: sinceDate } } : {}),
      },
      _count: { countryCode: true },
    }),
  ])

  const totals: Record<string, number> = {}
  for (const row of [...downloads, ...listens]) {
    if (row.countryCode) {
      totals[row.countryCode] = (totals[row.countryCode] ?? 0) + row._count.countryCode
    }
  }

  const dates = period === 'all' ? utcDaysBack(90) : utcDaysBack(period === '7d' ? 7 : 30)
  const hlsCounts = channel
    ? await fetchMeasuredHlsListenersByCountry(channel.slug, dates)
    : await fetchAllHlsListenersByCountry(dates)
  for (const [cc, n] of Object.entries(hlsCounts)) {
    totals[cc] = (totals[cc] ?? 0) + n
  }

  return Object.entries(totals)
    .map(([countryCode, count]) => ({
      countryCode,
      displayName: countryDisplayName(countryCode),
      count,
    }))
    .sort((a, b) => b.count - a.count)
}
