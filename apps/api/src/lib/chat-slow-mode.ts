// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { listeningPartyDurationSec } from '@tahti/shared'
import { PARTY_LOOKBACK_MS } from './listening-party.js'

/** The slow mode of the listening party playing on the channel right now,
 * in seconds; 0 when no live party has one. */
export async function liveChatSlowModeSec(
  prisma: Pick<PrismaClient, 'listeningParty'>,
  channelId: string,
  now: Date,
): Promise<number> {
  const parties = await prisma.listeningParty.findMany({
    where: {
      channelId,
      canceledAt: null,
      chatSlowModeSec: { gt: 0 },
      startAt: { lte: now, gte: new Date(now.getTime() - PARTY_LOOKBACK_MS) },
    },
    select: {
      startAt: true,
      chatSlowModeSec: true,
      release: { select: { tracks: { select: { durationSec: true } } } },
    },
  })
  for (const p of parties) {
    const endMs = p.startAt.getTime() + listeningPartyDurationSec(p.release.tracks) * 1000
    if (endMs > now.getTime()) return p.chatSlowModeSec
  }
  return 0
}

/** Whole seconds the sender still has to wait before posting again in the
 * channel's public chat; 0 when they may post. A signed-in sender is known
 * by account, anyone else by their per-channel fingerprint. */
export async function chatSlowModeWaitSec(
  prisma: Pick<PrismaClient, 'chatMessage'>,
  args: {
    channelId: string
    slowModeSec: number
    userId: string | null
    fingerprint: string | null
    now: Date
  },
): Promise<number> {
  const { channelId, slowModeSec, userId, fingerprint, now } = args
  if (slowModeSec <= 0 || (!userId && !fingerprint)) return 0
  const last = await prisma.chatMessage.findFirst({
    where: {
      channelId,
      fanOnly: false,
      createdAt: { gt: new Date(now.getTime() - slowModeSec * 1000) },
      OR: [
        ...(userId ? [{ userId }] : []),
        ...(fingerprint ? [{ fingerprintHash: fingerprint }] : []),
      ],
    },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  })
  if (!last) return 0
  return Math.max(
    1,
    Math.ceil((last.createdAt.getTime() + slowModeSec * 1000 - now.getTime()) / 1000),
  )
}
