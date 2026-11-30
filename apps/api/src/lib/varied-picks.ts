// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { Prisma, PrismaClient } from '@tahti/db'
import { listedArtistSoundWhere } from './listed-artist.js'
import { buildTopList } from './top-lists.js'

const PLAYABLE_PUBLIC: Prisma.SoundWhereInput = {
  isPublic: true,
  status: 'READY',
  OR: [{ mp3Key: { not: null } }, { flacKey: { not: null } }],
}

/** Artist accounts the curators keep out of Tahti Selects picks. */
export const SELECTS_EXCLUDED_USERNAMES = ['mikael-korhonen-fi']

/** How far down the newest uploads to look when the top list runs short;
 * a single album import can be dozens of rows from one artist. */
const NEWEST_SCAN = 300

export type ArtistCandidate = { id: string; channelId: string }

/** Takes candidates in order, at most `perArtist` from each artist channel,
 * skipping `excludedChannelIds`. */
export function pickAcrossArtists<T extends ArtistCandidate>(
  candidates: T[],
  limit: number,
  options: { perArtist?: number; excludedChannelIds?: Iterable<string> } = {},
): T[] {
  const perArtist = options.perArtist ?? 1
  const excluded = new Set(options.excludedChannelIds ?? [])
  const taken = new Map<string, number>()
  const picked: T[] = []
  for (const candidate of candidates) {
    if (picked.length >= limit) break
    if (excluded.has(candidate.channelId)) continue
    const count = taken.get(candidate.channelId) ?? 0
    if (count >= perArtist) continue
    taken.set(candidate.channelId, count + 1)
    picked.push(candidate)
  }
  return picked
}

/** Reorders candidates so consecutive rows come from different artists
 * (round-robin over artist channels, each artist keeping its own order). */
export function interleaveArtists<T extends ArtistCandidate>(candidates: T[]): T[] {
  const queues = new Map<string, T[]>()
  for (const candidate of candidates) {
    const queue = queues.get(candidate.channelId)
    if (queue) queue.push(candidate)
    else queues.set(candidate.channelId, [candidate])
  }
  const out: T[] = []
  const lanes = [...queues.values()]
  for (let round = 0; out.length < candidates.length; round++) {
    for (const lane of lanes) {
      const next = lane[round]
      if (next) out.push(next)
    }
  }
  return out
}

/** Playable public sounds by listed artists for a curated rotation: most
 * played first, then newest, never more than one per artist. Sounds owned by
 * `excludedUserIds`, on `excludedChannelIds` or by
 * `SELECTS_EXCLUDED_USERNAMES` are left out. */
export async function selectVariedSoundIds(
  prisma: PrismaClient,
  options: {
    limit: number
    excludedSoundIds?: string[]
    excludedUserIds?: string[]
    excludedChannelIds?: string[]
  },
): Promise<string[]> {
  const excludedSoundIds = options.excludedSoundIds ?? []
  const where: Prisma.SoundWhereInput = {
    ...PLAYABLE_PUBLIC,
    id: { notIn: excludedSoundIds },
    channel: {
      ...listedArtistSoundWhere.channel,
      ...(options.excludedUserIds?.length ? { userId: { notIn: options.excludedUserIds } } : {}),
    },
    NOT: { channel: { user: { username: { in: SELECTS_EXCLUDED_USERNAMES } } } },
  }

  const ranked = await buildTopList(prisma, { limit: 100 })
  const rankedIds = ranked.map((entry) => entry.soundId)
  const rankedRows = await prisma.sound.findMany({
    where: { ...where, id: { in: rankedIds, notIn: excludedSoundIds } },
    select: { id: true, channelId: true },
  })
  const rankOf = new Map(rankedIds.map((id, index) => [id, index]))
  rankedRows.sort((a, b) => (rankOf.get(a.id) ?? 0) - (rankOf.get(b.id) ?? 0))

  const newestRows = await prisma.sound.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: NEWEST_SCAN,
    select: { id: true, channelId: true },
  })

  const seen = new Set<string>()
  const candidates = [...rankedRows, ...newestRows].filter((row) => {
    if (seen.has(row.id)) return false
    seen.add(row.id)
    return true
  })
  return pickAcrossArtists(candidates, options.limit, {
    excludedChannelIds: options.excludedChannelIds,
  }).map((row) => row.id)
}
