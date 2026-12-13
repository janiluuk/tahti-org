// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { activeRadioShow, type PrismaClient } from '@tahti/db'

export type RadioShowOnAir = {
  id: string
  name: string
  description: string | null
  coverUrl: string | null
  endsAt: string
}

/** The named show on air, but only once the playing track is one of the
 * show's own: playout switches at its next playlist reload, so the label
 * never sits on a track from the general rotation. */
export async function showOnAirFor(
  prisma: PrismaClient,
  channelId: string,
  soundId: string | null,
  at: Date = new Date(),
): Promise<RadioShowOnAir | null> {
  if (!soundId) return null
  const show = await activeRadioShow(prisma, channelId, at)
  if (!show) return null
  let belongs = show.soundIds.includes(soundId)
  if (!belongs && show.genres.length > 0) {
    const sound = await prisma.sound.findUnique({
      where: { id: soundId },
      select: { genre: true },
    })
    const genre = sound?.genre?.toLowerCase()
    belongs = Boolean(genre && show.genres.some((g) => g.toLowerCase() === genre))
  }
  if (!belongs) return null
  return {
    id: show.id,
    name: show.name,
    description: show.description,
    coverUrl: show.coverUrl,
    endsAt: show.endsAt.toISOString(),
  }
}
