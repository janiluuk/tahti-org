// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'

export const ARTIST_NAME_CLAIMED = {
  error: 'artist_name_claimed',
  message:
    'That artist name belongs to another Tahti artist. Credit them under Credits with their profile instead.',
} as const

/** The username of an older account that already goes by `userId`'s display
 * name (as username or display name). Releases go to stores under the
 * display name, so the newer account can't deliver under it. */
export async function distributionNameTakenBy(
  prisma: PrismaClient,
  userId: string,
): Promise<string | null> {
  const owner = await prisma.user.findUnique({
    where: { id: userId },
    select: { displayName: true, createdAt: true },
  })
  const name = owner?.displayName?.trim().replace(/\s+/g, ' ')
  if (!owner || !name || name.length < 2) return null
  const other = await prisma.user.findFirst({
    where: {
      id: { not: userId },
      deletedAt: null,
      createdAt: { lt: owner.createdAt },
      OR: [
        { username: { equals: name, mode: 'insensitive' } },
        { displayName: { equals: name, mode: 'insensitive' } },
      ],
    },
    select: { username: true },
  })
  return other?.username ?? null
}

/** The username of another account whose username or display name is
 * exactly `artistName` (case and spacing ignored), unless that account is
 * credited on the track by profile. Null when the name is free to use. */
export async function artistNameClaimedByOther(
  prisma: PrismaClient,
  artistName: unknown,
  ownerUserId: string,
  credits?: unknown,
): Promise<string | null> {
  if (typeof artistName !== 'string') return null
  const name = artistName.trim().replace(/\s+/g, ' ')
  if (name.length < 2) return null
  const other = await prisma.user.findFirst({
    where: {
      id: { not: ownerUserId },
      deletedAt: null,
      OR: [
        { username: { equals: name, mode: 'insensitive' } },
        { displayName: { equals: name, mode: 'insensitive' } },
      ],
    },
    select: { username: true },
  })
  if (!other) return null
  const credited = Array.isArray(credits)
    ? credits.some(
        (credit) =>
          credit &&
          typeof credit === 'object' &&
          (credit as { artistUsername?: unknown }).artistUsername === other.username,
      )
    : false
  return credited ? null : other.username
}
