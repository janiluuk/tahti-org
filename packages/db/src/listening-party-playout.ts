// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@prisma/client'

import type { RadioShowPlaybackRow } from './radio-shows.js'

/** Mirrors PARTY_LOOKBACK_MS in the API and worker: a party that started
 * earlier than this can't still be playing. */
const PARTY_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000

export type ListeningPartyPlayout = {
  partyId: string
  startAt: Date
  endAt: Date
  rows: RadioShowPlaybackRow[]
}

/** The release a listening party on this channel is playing at `at`, as
 * playlist rows in track order, so the channel's own stream can air it in
 * step with the party page. Null when no party is on, or when any track has
 * no length or no ready audio file: the stream would drift from the party's
 * timeline, so the channel keeps its rotation instead. */
export async function activeListeningPartyPlayout(
  prisma: PrismaClient,
  channelId: string,
  at: Date = new Date(),
): Promise<ListeningPartyPlayout | null> {
  const parties = await prisma.listeningParty.findMany({
    where: {
      channelId,
      canceledAt: null,
      startAt: { lte: at, gte: new Date(at.getTime() - PARTY_LOOKBACK_MS) },
    },
    orderBy: { startAt: 'desc' },
    select: {
      id: true,
      startAt: true,
      release: {
        select: {
          tracks: {
            orderBy: { position: 'asc' },
            select: {
              title: true,
              durationSec: true,
              soundId: true,
            },
          },
        },
      },
    },
  })
  for (const party of parties) {
    const tracks = party.release.tracks
    const totalSec = tracks.reduce((sum, track) => sum + Math.max(0, track.durationSec ?? 0), 0)
    const endAt = new Date(party.startAt.getTime() + totalSec * 1000)
    if (tracks.length === 0 || at >= endAt) continue
    const soundIds = tracks.flatMap((track) => (track.soundId ? [track.soundId] : []))
    const sounds = new Map(
      (
        await prisma.sound.findMany({
          where: { id: { in: soundIds } },
          select: { id: true, status: true, mp3Key: true, flacKey: true },
        })
      ).map((sound) => [sound.id, sound]),
    )
    const rows: RadioShowPlaybackRow[] = []
    for (const track of tracks) {
      const sound = track.soundId ? sounds.get(track.soundId) : undefined
      const playbackKey = sound?.status === 'READY' ? (sound.flacKey ?? sound.mp3Key) : null
      if (!sound || !playbackKey || !track.durationSec || track.durationSec <= 0) return null
      rows.push({ id: sound.id, title: track.title, playbackKey, durationSec: track.durationSec })
    }
    return { partyId: party.id, startAt: party.startAt, endAt, rows }
  }
  return null
}
