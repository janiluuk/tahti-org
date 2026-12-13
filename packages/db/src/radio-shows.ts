// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@prisma/client'

import { playableRotationSoundWhere } from './playable-rotation.js'
import { activeSlot } from './radio-show-schedule.js'

export type ActiveRadioShow = {
  id: string
  name: string
  description: string | null
  coverUrl: string | null
  soundIds: string[]
  genres: string[]
  startedAt: Date
  endsAt: Date
}

export type RadioShowPlaybackRow = {
  id: string
  title: string
  playbackKey: string
  durationSec: number | null
}

const GENRE_TAKE = 200

/** The show on air on a channel right now, if a slot is running. */
export async function activeRadioShow(
  prisma: PrismaClient,
  channelId: string,
  at: Date = new Date(),
): Promise<ActiveRadioShow | null> {
  const themes = await prisma.radioShowTheme.findMany({
    where: { channelId },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      name: true,
      description: true,
      coverUrl: true,
      soundIds: true,
      genres: true,
      slots: { select: { dayOfWeek: true, startMinute: true, durationMinutes: true } },
    },
  })
  for (const theme of themes) {
    const on = activeSlot(theme.slots, at)
    if (on) {
      return {
        id: theme.id,
        name: theme.name,
        description: theme.description,
        coverUrl: theme.coverUrl,
        soundIds: theme.soundIds,
        genres: theme.genres,
        startedAt: on.startedAt,
        endsAt: on.endsAt,
      }
    }
  }
  return null
}

/** What a show airs: its hand-picked tracks in order, then public tracks
 * of its genres, skipping anything private, unready or without a file. */
export async function radioShowPlaybackRows(
  prisma: PrismaClient,
  show: Pick<ActiveRadioShow, 'soundIds' | 'genres'>,
): Promise<RadioShowPlaybackRow[]> {
  const select = {
    id: true,
    title: true,
    mp3Key: true,
    flacKey: true,
    durationSec: true,
  } as const
  const picked = show.soundIds.length
    ? await prisma.sound.findMany({
        where: { id: { in: show.soundIds }, ...playableRotationSoundWhere },
        select,
      })
    : []
  const byId = new Map(picked.map((sound) => [sound.id, sound]))
  const ordered = show.soundIds.flatMap((id) => {
    const sound = byId.get(id)
    return sound ? [sound] : []
  })
  const genreSounds = show.genres.length
    ? await prisma.sound.findMany({
        where: {
          ...playableRotationSoundWhere,
          genre: { in: show.genres, mode: 'insensitive' },
          id: { notIn: show.soundIds },
        },
        orderBy: { createdAt: 'desc' },
        take: GENRE_TAKE,
        select,
      })
    : []
  return [...ordered, ...genreSounds].flatMap((sound) => {
    const playbackKey = sound.flacKey ?? sound.mp3Key
    return playbackKey
      ? [{ id: sound.id, title: sound.title, playbackKey, durationSec: sound.durationSec }]
      : []
  })
}
