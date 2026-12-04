// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import {
  patternFraudAppealFiledCopy,
  patternFraudAppealResolvedCopy,
  resolveNotificationLocale,
  type PrismaClient,
} from '@tahti/db'
import { availableUserWhere } from './listed-artist.js'

const APPEALS_URL = '/admin/moderation?queue=appeals'
const MY_APPEALS_URL = '/studio/appeals'

/** Tells every available board member that an artist appealed a
 * pattern-fraud flag, so it doesn't wait unseen in Admin. The artist is left
 * out when they sit on the board themselves. */
export async function notifyBoardOfPatternFraudAppeal(
  prisma: PrismaClient,
  appeal: { artistId: string; channelSlug: string; code: string },
): Promise<void> {
  const board = await prisma.user.findMany({
    where: { isBoard: true, id: { not: appeal.artistId }, ...availableUserWhere },
    select: { id: true, uiLocale: true },
  })
  if (board.length === 0) return
  await prisma.notification.createMany({
    data: board.map((member) => {
      const copy = patternFraudAppealFiledCopy(
        resolveNotificationLocale(member.uiLocale),
        appeal.channelSlug,
        appeal.code,
      )
      return {
        userId: member.id,
        type: 'PATTERN_FRAUD_APPEAL_FILED' as const,
        title: copy.title,
        body: copy.body,
        url: APPEALS_URL,
      }
    }),
  })
}

/** Tells the artist the board closed their appeal, with the board's note. */
export async function notifyArtistOfPatternFraudAppealOutcome(
  prisma: PrismaClient,
  appeal: { artistId: string; status: 'ACTIONED' | 'DISMISSED'; resolutionNote: string | null },
): Promise<void> {
  const artist = await prisma.user.findFirst({
    where: { id: appeal.artistId, ...availableUserWhere },
    select: { id: true, uiLocale: true },
  })
  if (!artist) return
  const copy = patternFraudAppealResolvedCopy(
    resolveNotificationLocale(artist.uiLocale),
    appeal.status,
    appeal.resolutionNote,
  )
  await prisma.notification.create({
    data: {
      userId: artist.id,
      type: 'PATTERN_FRAUD_APPEAL_RESOLVED',
      title: copy.title,
      body: copy.body?.slice(0, 500) ?? null,
      url: MY_APPEALS_URL,
    },
  })
}
