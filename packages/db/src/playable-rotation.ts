// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { Prisma, PrismaClient } from '@prisma/client'

export type RotationReadiness = 'ready' | 'not-playable' | 'missing-audio' | 'unverified'

/**
 * Whether a sound may join a 24/7 rotation right now. A sound is ready only
 * when the database says it is playable and storage confirms at least one of
 * its playback files exists. `unverified` means storage could not answer, so
 * the caller must not add the sound. `publishing` is for callers that make the
 * sound public in the same step (e.g. approving a submission), so visibility
 * is not checked before that step.
 */
export async function rotationReadiness(
  prisma: PrismaClient,
  soundId: string,
  exists: (key: string) => Promise<boolean | null>,
  options: { publishing?: boolean } = {},
): Promise<RotationReadiness> {
  const playable: Prisma.SoundWhereInput = options.publishing
    ? { ...playableRotationSoundWhere, isPublic: undefined }
    : playableRotationSoundWhere
  const sound = await prisma.sound.findFirst({
    where: { id: soundId, ...playable },
    select: { mp3Key: true, flacKey: true },
  })
  if (!sound) return 'not-playable'
  const keys = [sound.flacKey, sound.mp3Key].filter((key): key is string => Boolean(key))
  const results = await Promise.all(keys.map((key) => exists(key)))
  if (results.some((found) => found === true)) return 'ready'
  if (results.every((found) => found === false)) return 'missing-audio'
  return 'unverified'
}

/** The sound ids from `soundIds` that pass `rotationReadiness`, in order. */
export async function filterRotationReady(
  prisma: PrismaClient,
  soundIds: string[],
  exists: (key: string) => Promise<boolean | null>,
): Promise<string[]> {
  const ready: string[] = []
  for (const soundId of soundIds) {
    if ((await rotationReadiness(prisma, soundId, exists)) === 'ready') ready.push(soundId)
  }
  return ready
}

/**
 * A sound the 24/7 rotation can air and a listener may hear: public, transcoded,
 * with a file the fallback M3U (`/internal/channels/:id/fallback.m3u`) can play.
 */
export const playableRotationSoundWhere: Prisma.SoundWhereInput = {
  isPublic: true,
  status: 'READY',
  unplayableAt: null,
  OR: [{ mp3Key: { not: null } }, { flacKey: { not: null } }],
}

/**
 * Channel filter for a 24/7 rotation that has something to air: its own
 * sounds, a curated rotation (Tahti Selects), or the collection the Manage
 * panel switched the rotation to. Without one, Liquidsoap streams silence.
 */
export const playableRotationChannelWhere: Prisma.ChannelWhereInput = {
  OR: [
    { sounds: { some: playableRotationSoundWhere } },
    { curatedRotationItems: { some: { sound: playableRotationSoundWhere } } },
    { activeFallbackCollection: { items: { some: { sound: playableRotationSoundWhere } } } },
  ],
}
