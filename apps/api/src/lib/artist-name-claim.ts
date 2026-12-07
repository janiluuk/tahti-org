// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'

export const ARTIST_NAME_CLAIMED = {
  error: 'artist_name_claimed',
  message:
    'That artist name belongs to another Tahti artist. Credit them under Credits with their profile instead.',
} as const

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
