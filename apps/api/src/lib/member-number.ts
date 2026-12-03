// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { Prisma } from '@tahti/db'

/** Held for the length of the enclosing transaction, so two memberships being
 * activated at once cannot both read the same highest number. */
const MEMBER_NUMBER_LOCK = 'tahti:member-number'

type MemberNumberClient = Pick<Prisma.TransactionClient, 'user' | '$executeRaw'>

/**
 * The member number for a user inside a membership transaction: the one they
 * already have (kept for life, also across renewals), else the next free one
 * after the highest ever given. Call it only from within `prisma.$transaction`
 * and write the result in the same transaction.
 */
export async function assignMemberNumber(
  tx: MemberNumberClient,
  existing: number | null | undefined,
): Promise<number> {
  if (existing != null) return existing
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${MEMBER_NUMBER_LOCK}))`
  const max = await tx.user.aggregate({ _max: { memberNumber: true } })
  return (max._max.memberNumber ?? 0) + 1
}
