// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { Prisma, type PrismaClient } from '@tahti/db'
import { PUBLIC_RANKING_EXCLUDED_USERNAMES } from '@tahti/shared'
import { getCachedJson } from './json-cache.js'
import { availableUserWhere } from './listed-artist.js'
import { trackArtistName } from './safe-names.js'

const rankingExcludedUsernamesSql = Prisma.join(
  PUBLIC_RANKING_EXCLUDED_USERNAMES.map((username) => Prisma.sql`${username}`),
)

/** Listed-artist rules plus the shared ranking exclusion list (yaniho, …). */
const rankingSoundWhere: Prisma.SoundWhereInput = {
  channel: {
    user: {
      ...availableUserWhere,
      username: { notIn: [...PUBLIC_RANKING_EXCLUDED_USERNAMES] },
    },
  },
}

const SHORT_CACHE_TTL_SEC = 30
const LONG_CACHE_TTL_SEC = 600
const LONG_WINDOW_MS = 8 * 86_400_000

/** Month, half-year and all-time rankings barely move between requests, so
 * they are cached longer than the week window. */
function cacheTtlSec(since: Date | undefined): number {
  if (!since || Date.now() - since.getTime() > LONG_WINDOW_MS) return LONG_CACHE_TTL_SEC
  return SHORT_CACHE_TTL_SEC
}

/** Buckets `since` to a fixed cache-key granularity — the underlying query
 * still uses the precise Date, this only controls how often the cache key
 * rotates (every `ttlSec`, independent of exact request timing). */
function sinceBucketKey(since: Date | undefined, ttlSec: number): string {
  if (!since) return 'all'
  return String(Math.floor(since.getTime() / (ttlSec * 1000)))
}

export type TopListPeriod = 'week' | 'month' | 'half_year' | 'all_time'

export function periodSince(period: TopListPeriod): Date | undefined {
  const DAY_MS = 86_400_000
  switch (period) {
    case 'week':
      return new Date(Date.now() - 7 * DAY_MS)
    case 'month':
      return new Date(Date.now() - 30 * DAY_MS)
    case 'half_year':
      return new Date(Date.now() - 182 * DAY_MS)
    case 'all_time':
      return undefined
  }
}

export interface TopListEntry {
  soundId: string
  listens: number
  title: string
  artistName: string
  /** The channel owner's avatar when they are the credited artist. */
  artistAvatarUrl: string | null
  channelSlug: string
  bannerUrl: string | null
  genre: string | null
  contentType: string
}

const topListSoundSelect = {
  id: true,
  title: true,
  artistName: true,
  bannerUrl: true,
  genre: true,
  contentType: true,
  channel: {
    select: {
      slug: true,
      user: { select: { username: true, displayName: true, avatarUrl: true } },
    },
  },
} as const

function rankedListenWhere(
  since: Date | undefined,
  extraWhere: Prisma.SoundWhereInput,
): Prisma.ListenEventWhereInput {
  return {
    ...(since ? { playedAt: { gte: since } } : {}),
    sound: {
      isPublic: true,
      status: 'READY',
      topListsEligible: true,
      ...rankingSoundWhere,
      ...extraWhere,
    },
  }
}

/** Joins the display rows for already-counted tracks, keeping only the ones
 * still found, ordered by listens and then sound id. */
async function toEntries(
  prisma: PrismaClient,
  counted: Array<{ soundId: string; listens: number }>,
  sort: 'desc' | 'asc',
): Promise<TopListEntry[]> {
  if (counted.length === 0) return []
  const countById = new Map(counted.map((c) => [c.soundId, c.listens]))
  const items = await prisma.sound.findMany({
    where: { id: { in: counted.map((c) => c.soundId) } },
    select: topListSoundSelect,
  })
  const direction = sort === 'asc' ? 1 : -1
  return items
    .map((item) => ({
      soundId: item.id,
      listens: countById.get(item.id) ?? 0,
      title: item.title,
      artistName: trackArtistName(item),
      artistAvatarUrl: item.artistName ? null : item.channel.user.avatarUrl,
      channelSlug: item.channel.slug,
      bannerUrl: item.bannerUrl,
      genre: item.genre,
      contentType: item.contentType,
    }))
    .sort((a, b) => direction * (a.listens - b.listens) || (a.soundId < b.soundId ? -1 : 1))
}

export async function buildTopList(
  prisma: PrismaClient,
  opts: {
    since?: Date
    contentTypes?: string[]
    genre?: string
    limit?: number
    /** 'asc' ranks least-listened first — still only among tracks with at
     * least one listen in the window, not the whole unplayed catalog. */
    sort?: 'desc' | 'asc'
  } = {},
): Promise<TopListEntry[]> {
  // Rankings don't need per-request freshness — a short cache collapses
  // every visitor hitting the same period/filter combination (the vast
  // majority of traffic, since the UI only offers a handful of presets)
  // into one groupBy+findMany instead of one per request.
  const ttlSec = cacheTtlSec(opts.since)
  const sort = opts.sort ?? 'desc'
  const limit = opts.limit ?? 20
  const key = `top-list:${sinceBucketKey(opts.since, ttlSec)}:${(opts.contentTypes ?? []).slice().sort().join(',')}:${opts.genre ?? ''}:${sort}:${limit}`
  return getCachedJson(key, ttlSec, async () => {
    const where: Prisma.SoundWhereInput = {}
    if (opts.contentTypes && opts.contentTypes.length > 0) {
      where.contentType = { in: opts.contentTypes as Prisma.EnumSoundContentTypeFilter['in'] }
    }
    if (opts.genre) where.genre = opts.genre
    const grouped = await prisma.listenEvent.groupBy({
      by: ['soundId'],
      where: rankedListenWhere(opts.since, where),
      _count: { soundId: true },
      orderBy: [{ _count: { soundId: sort } }, { soundId: 'asc' }],
      take: limit,
    })
    return toEntries(
      prisma,
      grouped.map((g) => ({ soundId: g.soundId, listens: g._count.soundId })),
      sort,
    )
  })
}

export interface TopListBucket {
  bucket: string
  entries: TopListEntry[]
}

/** Admin view: one ranked mini-list per content-type or per genre, ordered by
 * each bucket's own top entry so the busiest categories surface first. */
export async function buildTopListsByDimension(
  prisma: PrismaClient,
  opts: {
    since?: Date
    dimension: 'type' | 'genre'
    limitPerBucket?: number
    sort?: 'desc' | 'asc'
    userId?: string
  },
): Promise<TopListBucket[]> {
  const ttlSec = SHORT_CACHE_TTL_SEC
  const sort = opts.sort ?? 'desc'
  const limitPerBucket = opts.limitPerBucket ?? 10
  const key = `top-list-dim:${sinceBucketKey(opts.since, ttlSec)}:${opts.dimension}:${opts.userId ?? ''}:${sort}:${limitPerBucket}`
  return getCachedJson(key, ttlSec, async () => {
    // Mirrors rankedListenWhere + rankingSoundWhere, ranked per bucket in
    // SQL so only each bucket's winners leave the database.
    const bucketExpr =
      opts.dimension === 'type'
        ? Prisma.sql`s."contentType"::text`
        : Prisma.sql`COALESCE(s."genre", 'Unspecified')`
    const direction = sort === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`
    const winners = await prisma.$queryRaw<
      Array<{ bucket: string; soundId: string; listens: number }>
    >`
      SELECT "bucket", "soundId", "listens"
      FROM (
        SELECT "bucket", "soundId", "listens",
               ROW_NUMBER() OVER (PARTITION BY "bucket" ORDER BY "listens" ${direction}, "soundId" ASC) AS rn
        FROM (
          SELECT ${bucketExpr} AS "bucket", e."soundId", COUNT(*)::int AS "listens"
          FROM "engagement"."ListenEvent" e
          JOIN "channel"."Sound" s ON s."id" = e."soundId"
          JOIN "channel"."Channel" c ON c."id" = s."channelId"
          JOIN "core"."User" u ON u."id" = c."userId"
          WHERE s."isPublic" AND s."status" = 'READY' AND s."topListsEligible"
            AND u."deletedAt" IS NULL AND u."suspendedAt" IS NULL
            AND u."username" NOT IN (${rankingExcludedUsernamesSql})
            ${opts.since ? Prisma.sql`AND e."playedAt" >= ${opts.since}` : Prisma.empty}
            ${opts.userId ? Prisma.sql`AND c."userId" = ${opts.userId}` : Prisma.empty}
          GROUP BY 1, e."soundId"
        ) counted
      ) ranked
      WHERE rn <= ${limitPerBucket}
      ORDER BY rn, "listens" ${direction}, "soundId" ASC
    `
    if (winners.length === 0) return []
    const winnersByBucket = new Map<string, Array<{ soundId: string; listens: number }>>()
    for (const row of winners) {
      const list = winnersByBucket.get(row.bucket) ?? []
      list.push({ soundId: row.soundId, listens: row.listens })
      winnersByBucket.set(row.bucket, list)
    }
    const entries = await toEntries(prisma, [...winnersByBucket.values()].flat(), sort)
    const entryById = new Map(entries.map((e) => [e.soundId, e]))
    return [...winnersByBucket.entries()]
      .map(([bucket, winners]) => ({
        bucket,
        entries: winners.flatMap((w) => entryById.get(w.soundId) ?? []),
      }))
      .sort((a, b) => (b.entries[0]?.listens ?? 0) - (a.entries[0]?.listens ?? 0))
  })
}

/** Best (lowest) 1-based rank for each requested track across the two lists
 * the public rank badge cares about — this month's top 50, and all-time's
 * top 50 — or undefined if it doesn't place in either. */
export async function rankLookup(
  prisma: PrismaClient,
  soundIds: string[],
): Promise<Map<string, number>> {
  if (soundIds.length === 0) return new Map()

  const [monthList, allTimeList] = await Promise.all([
    buildTopList(prisma, { since: periodSince('month'), limit: 50 }),
    buildTopList(prisma, { limit: 50 }),
  ])

  const best = new Map<string, number>()
  for (const list of [monthList, allTimeList]) {
    list.forEach((entry, i) => {
      if (!soundIds.includes(entry.soundId)) return
      const rank = i + 1
      const existing = best.get(entry.soundId)
      if (existing === undefined || rank < existing) best.set(entry.soundId, rank)
    })
  }
  return best
}
