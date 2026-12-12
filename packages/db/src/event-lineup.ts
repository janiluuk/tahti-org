// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@prisma/client'

export type EventLineupEntry = {
  name: string
  url: string | null
  username: string | null
}

const key = (value: string) => value.trim().toLocaleLowerCase('fi')

/**
 * Links each lineup name to a Tahti artist when exactly one artist with a
 * channel has that display name or username (case ignored). Names that match
 * nobody, or more than one artist, stay plain so a guess never points at the
 * wrong person.
 */
export async function linkLineupToArtists(
  prisma: Pick<PrismaClient, 'user'>,
  entries: ReadonlyArray<{ name: string; url?: string | null }>,
): Promise<EventLineupEntry[]> {
  const names = [...new Set(entries.map((entry) => entry.name.trim()).filter(Boolean))]
  if (names.length === 0) return []
  const users = await prisma.user.findMany({
    where: {
      channel: { isNot: null },
      OR: [
        { displayName: { in: names, mode: 'insensitive' } },
        { username: { in: names.map(key), mode: 'insensitive' } },
      ],
    },
    select: { username: true, displayName: true },
  })
  const matches = new Map<string, Set<string>>()
  for (const user of users) {
    for (const label of [user.displayName, user.username]) {
      if (!label) continue
      const found = matches.get(key(label)) ?? new Set<string>()
      found.add(user.username)
      matches.set(key(label), found)
    }
  }
  return entries
    .map((entry) => ({ name: entry.name.trim(), url: entry.url?.trim() || null }))
    .filter((entry) => entry.name)
    .map((entry) => {
      const found = matches.get(key(entry.name))
      return { ...entry, username: found?.size === 1 ? [...found][0]! : null }
    })
}
