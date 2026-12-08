// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@prisma/client'
import { actorDisplayName } from './display-name.js'
import { playableRotationSoundWhere } from './playable-rotation.js'

/** Mirrors TAHTI_SELECTS_SLUG / TAHTI_RADIO_SLUG in @tahti/shared (not importable here). */
const SELECTS_SLUG = 'tahti-selects'
const RADIO_SLUG = 'tahti-radio'

export const AI_DJ_PLATFORM_STATION_SLUGS = [RADIO_SLUG, SELECTS_SLUG] as const

export interface AiDjPoolTrack {
  id: string
  title: string
  artistName: string
  description: string | null
  genre: string | null
  durationSec: number | null
  artistChannelId: string
  artistSlug: string
  artistBio: string | null
  artistOptedOut: boolean
}

/**
 * The tracks a platform station airs in its 24/7 rotation: its curated list, or
 * (Tahti Radio with none of its own) the Tahti Selects list it relays.
 */
export async function aiDjStationPool(
  prisma: PrismaClient,
  station: { id: string; slug: string },
  take = 200,
): Promise<AiDjPoolTrack[]> {
  const load = (channelId: string) =>
    prisma.curatedRotationItem.findMany({
      where: { channelId, sound: playableRotationSoundWhere },
      orderBy: { position: 'asc' },
      take,
      select: {
        sound: {
          select: {
            id: true,
            title: true,
            artistName: true,
            description: true,
            genre: true,
            durationSec: true,
            channel: {
              select: {
                id: true,
                slug: true,
                aiDjOptOut: true,
                user: { select: { username: true, displayName: true, bio: true } },
              },
            },
          },
        },
      },
    })

  let items = await load(station.id)
  if (items.length === 0 && station.slug === RADIO_SLUG) {
    const selects = await prisma.channel.findUnique({
      where: { slug: SELECTS_SLUG },
      select: { id: true },
    })
    if (selects) items = await load(selects.id)
  }

  return items.map(({ sound }) => ({
    id: sound.id,
    title: sound.title,
    artistName: sound.artistName?.trim() || actorDisplayName(sound.channel.user),
    description: sound.description,
    genre: sound.genre,
    durationSec: sound.durationSec,
    artistChannelId: sound.channel.id,
    artistSlug: sound.channel.slug,
    artistBio: sound.channel.user.bio,
    artistOptedOut: sound.channel.aiDjOptOut,
  }))
}
