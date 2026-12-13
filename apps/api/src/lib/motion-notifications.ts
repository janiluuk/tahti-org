// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { availableUserWhere } from '@tahti/db'
import { governanceNoticeCopy, type GovernanceNotice } from '@tahti/shared'
import { notificationLocales } from './notification-locales.js'

/** The notification rows for `ids`, each in its member's language. */
export async function localizedGovernanceRows<T extends string>(
  prisma: PrismaClient,
  ids: string[],
  notice: GovernanceNotice,
  row: { type: T; actorUserId: string; url: string },
) {
  const localeOf = await notificationLocales(prisma, ids)
  return ids.map((userId) => ({
    userId,
    ...row,
    ...governanceNoticeCopy(localeOf(userId), notice),
  }))
}

/** Members who can still read a notification, without the board member who
 * made the change (they already know). */
export async function membersToNotify(
  prisma: PrismaClient,
  actorUserId: string,
): Promise<string[]> {
  const members = await prisma.user.findMany({
    where: { isMember: true, id: { not: actorUserId }, ...availableUserWhere },
    select: { id: true },
  })
  return members.map((member) => member.id)
}

/**
 * Tells every member that a motion is open for voting. Until now a member
 * only found an open motion by visiting the governance page, so a short
 * voting window could pass unnoticed. Returns how many were told.
 */
export async function notifyMembersOfMotionOpened(
  prisma: PrismaClient,
  motion: { id: string; title: string; closeAt: Date },
  actorUserId: string,
): Promise<number> {
  const ids = await membersToNotify(prisma, actorUserId)
  if (ids.length === 0) return 0
  await prisma.notification.createMany({
    data: await localizedGovernanceRows(
      prisma,
      ids,
      { kind: 'motion-opened', title: motion.title, closeAt: motion.closeAt },
      { type: 'MOTION_OPENED' as const, actorUserId, url: `/governance/motions/${motion.id}` },
    ),
  })
  return ids.length
}

/**
 * Tells every member how a motion ended once the board closes it. The tally
 * is public from that moment (see GET /api/v1/governance/motions/:id), so the
 * notification can carry it. Returns how many were told.
 */
export async function notifyMembersOfMotionResult(
  prisma: PrismaClient,
  motion: { id: string; title: string },
  actorUserId: string,
): Promise<number> {
  const ids = await membersToNotify(prisma, actorUserId)
  if (ids.length === 0) return 0
  const votes = await prisma.vote.groupBy({
    by: ['choice'],
    where: { motionId: motion.id },
    _count: { _all: true },
  })
  const tally = { YES: 0, NO: 0, ABSTAIN: 0 }
  for (const row of votes) tally[row.choice] = row._count._all
  await prisma.notification.createMany({
    data: await localizedGovernanceRows(
      prisma,
      ids,
      {
        kind: 'motion-result',
        title: motion.title,
        yes: tally.YES,
        no: tally.NO,
        abstain: tally.ABSTAIN,
      },
      { type: 'MOTION_RESULT' as const, actorUserId, url: `/governance/motions/${motion.id}` },
    ),
  })
  return ids.length
}

/**
 * Tells the proposer that a member seconded their draft. A second was only
 * visible as a count on the governance page, so a proposer had to keep
 * checking back to learn the draft had support. Returns whether they were told.
 */
export async function notifyProposerOfSecond(
  prisma: PrismaClient,
  motion: { id: string; title: string; proposedBy: string },
  actorUserId: string,
): Promise<boolean> {
  const proposer = await prisma.user.findFirst({
    where: { id: motion.proposedBy, isMember: true, ...availableUserWhere },
    select: { id: true },
  })
  if (!proposer || proposer.id === actorUserId) return false
  await prisma.notification.createMany({
    data: await localizedGovernanceRows(
      prisma,
      [proposer.id],
      { kind: 'motion-seconded', title: motion.title },
      { type: 'MOTION_SECONDED' as const, actorUserId, url: `/governance/motions/${motion.id}` },
    ),
  })
  return true
}

/**
 * Tells the proposer that someone commented on their motion. The discussion
 * thread is where members ask the proposer to clarify or change a draft, and
 * nothing told the proposer a question was waiting. Returns whether they
 * were told (never for their own comment).
 */
export async function notifyProposerOfComment(
  prisma: PrismaClient,
  motion: { id: string; title: string; proposedBy: string },
  actorUserId: string,
): Promise<boolean> {
  if (motion.proposedBy === actorUserId) return false
  const proposer = await prisma.user.findFirst({
    where: { id: motion.proposedBy, isMember: true, ...availableUserWhere },
    select: { id: true },
  })
  if (!proposer) return false
  await prisma.notification.createMany({
    data: await localizedGovernanceRows(
      prisma,
      [proposer.id],
      { kind: 'motion-comment', title: motion.title },
      { type: 'MOTION_COMMENT' as const, actorUserId, url: `/governance/motions/${motion.id}` },
    ),
  })
  return true
}

/**
 * Tells every member that the board circulated a motion draft for seconds.
 * A draft only gathered seconds from members who happened to look at the
 * list. Returns how many were told.
 */
export async function notifyMembersOfMotionCirculated(
  prisma: PrismaClient,
  motion: { id: string; title: string },
  actorUserId: string,
): Promise<number> {
  const ids = await membersToNotify(prisma, actorUserId)
  if (ids.length === 0) return 0
  await prisma.notification.createMany({
    data: await localizedGovernanceRows(
      prisma,
      ids,
      { kind: 'motion-circulated', title: motion.title },
      {
        type: 'MOTION_CIRCULATED' as const,
        actorUserId,
        url: `/governance/motions/${motion.id}`,
      },
    ),
  })
  return ids.length
}
