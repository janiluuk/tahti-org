// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@prisma/client'

const KEEP_MS = 7 * 24 * 60 * 60 * 1000

/** Remembers what an internet station's programme page reported, adding a
 * row only when it changed since the last one, and forgets plays older than
 * a week. Returns true when a new play was stored. */
export async function recordInternetRadioPlay(
  prisma: PrismaClient,
  programmingUrl: string,
  nowPlaying: { title: string | null; artist: string | null } | null,
  at: Date = new Date(),
): Promise<boolean> {
  const title = nowPlaying?.title?.trim() || null
  const artist = nowPlaying?.artist?.trim() || null
  if (!title && !artist) return false
  const last = await prisma.internetRadioPlay.findFirst({
    where: { programmingUrl },
    orderBy: { playedAt: 'desc' },
    select: { title: true, artist: true },
  })
  if (last && last.title === title && last.artist === artist) return false
  await prisma.internetRadioPlay.create({
    data: { programmingUrl, title, artist, playedAt: at },
  })
  await prisma.internetRadioPlay.deleteMany({
    where: { programmingUrl, playedAt: { lt: new Date(at.getTime() - KEEP_MS) } },
  })
  return true
}
