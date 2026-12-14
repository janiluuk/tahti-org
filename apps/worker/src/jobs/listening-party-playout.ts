// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { activeListeningPartyPlayout } from '@tahti/db'
import { syncChannelSoundFallbackCache } from '../lib/sound-fallback-cache.js'
import { reloadChannelRotation } from '../lib/orchestrator.js'

const PARTY_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000

export interface ListeningPartyPlayoutDeps {
  now?: Date
  refreshCache?: (channelId: string) => Promise<void>
  reload?: (channelId: string) => Promise<boolean>
}

async function refreshLocalCache(prisma: PrismaClient, channelId: string): Promise<void> {
  const cacheRoot = process.env.SOUND_CACHE_ROOT ?? ''
  if (cacheRoot) await syncChannelSoundFallbackCache(prisma, channelId, cacheRoot)
}

/**
 * Switches a host channel's own stream to its listening party when the party
 * starts, and back to the rotation when it ends, instead of waiting for
 * Liquidsoap's half-hourly playlist reload. Only parties whose every track has
 * a length and a ready file air; the rest stay on the party page alone. Each
 * switch is claimed once with a conditional update.
 */
export async function processListeningPartyPlayoutJob(
  prisma: PrismaClient,
  deps: ListeningPartyPlayoutDeps = {},
): Promise<{ started: number; ended: number }> {
  const now = deps.now ?? new Date()
  const refreshCache = deps.refreshCache ?? ((id: string) => refreshLocalCache(prisma, id))
  const reload = deps.reload ?? reloadChannelRotation

  const parties = await prisma.listeningParty.findMany({
    where: {
      canceledAt: null,
      startAt: { lte: now, gte: new Date(now.getTime() - PARTY_LOOKBACK_MS) },
      OR: [{ playoutStartedAt: null }, { playoutEndedAt: null }],
    },
    select: { id: true, channelId: true, playoutStartedAt: true },
  })

  let started = 0
  let ended = 0
  for (const party of parties) {
    const playout = await activeListeningPartyPlayout(prisma, party.channelId, now)
    const onAir = playout?.partyId === party.id
    if (!party.playoutStartedAt) {
      const claimed = await prisma.listeningParty.updateMany({
        where: { id: party.id, playoutStartedAt: null },
        data: onAir ? { playoutStartedAt: now } : { playoutStartedAt: now, playoutEndedAt: now },
      })
      if (claimed.count === 0 || !onAir) continue
      await refreshCache(party.channelId)
      if (await reload(party.channelId)) started++
      continue
    }
    if (onAir) continue
    const claimed = await prisma.listeningParty.updateMany({
      where: { id: party.id, playoutEndedAt: null },
      data: { playoutEndedAt: now },
    })
    if (claimed.count === 0) continue
    await refreshCache(party.channelId)
    if (await reload(party.channelId)) ended++
  }
  return { started, ended }
}
