// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { Prisma, PrismaClient } from '@prisma/client'

import { playableRotationSoundWhere } from './playable-rotation.js'
import { activeSlot } from './radio-show-schedule.js'

export type ActiveRadioShow = {
  id: string
  name: string
  description: string | null
  coverUrl: string | null
  soundIds: string[]
  genres: string[]
  tags: string[]
  bpmMin: number | null
  bpmMax: number | null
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
      tags: true,
      bpmMin: true,
      bpmMax: true,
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
        tags: theme.tags,
        bpmMin: theme.bpmMin,
        bpmMax: theme.bpmMax,
        startedAt: on.startedAt,
        endsAt: on.endsAt,
      }
    }
  }
  return null
}

export type RadioShowRules = Pick<ActiveRadioShow, 'genres' | 'tags' | 'bpmMin' | 'bpmMax'>

function bpmWhere(min: number | null, max: number | null): Prisma.SoundWhereInput | null {
  if (min == null && max == null) return null
  const range = { ...(min != null ? { gte: min } : {}), ...(max != null ? { lte: max } : {}) }
  return { OR: [{ bpm: range }, { bpm: null, bpmDetected: range }] }
}

/** Which tracks a show's rules take beyond its hand-picked ones: any of its
 * genres or tags, inside its tempo window. A tempo window alone takes every
 * track in it; no rules take none. */
export function radioShowRuleWhere(show: RadioShowRules): Prisma.SoundWhereInput | null {
  const match: Prisma.SoundWhereInput[] = []
  if (show.genres.length) match.push({ genre: { in: show.genres, mode: 'insensitive' } })
  if (show.tags.length) match.push({ tags: { hasSome: show.tags } })
  const tempo = bpmWhere(show.bpmMin, show.bpmMax)
  if (!match.length && !tempo) return null
  return {
    AND: [...(match.length ? [{ OR: match }] : []), ...(tempo ? [tempo] : [])],
  }
}

/** What a show airs: its hand-picked tracks in order, then public tracks
 * its rules take, skipping anything private, unready or without a file. */
export async function radioShowPlaybackRows(
  prisma: PrismaClient,
  show: Pick<ActiveRadioShow, 'soundIds'> & RadioShowRules,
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
  const rules = radioShowRuleWhere(show)
  const genreSounds = rules
    ? await prisma.sound.findMany({
        where: {
          AND: [playableRotationSoundWhere, rules, { id: { notIn: show.soundIds } }],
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
