// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@prisma/client'

/** More missing files than this in one hour reads as a storage outage (an
 * empty MinIO mount), not broken tracks, so nothing more is taken down. */
export const UNPLAYABLE_HOURLY_LIMIT = 100

export type QuarantineResult = 'quarantined' | 'already' | 'not-found' | 'throttled'

export type ReconcileSoundPlaybackResult =
  | { outcome: 'ok' }
  | { outcome: 'repaired'; clearedKey: 'flacKey' | 'mp3Key' }
  | { outcome: QuarantineResult }

/** The storage keys a listener or the radio plays a sound from. */
export function soundPlaybackKeys(sound: {
  mp3Key: string | null
  flacKey: string | null
}): string[] {
  return [sound.mp3Key, sound.flacKey].filter((key): key is string => Boolean(key))
}

/** Checks a sound's playback files in storage: if one of flac/mp3 is missing
 * while the other is present, drops the dead key so playback immediately uses
 * the live file; if every playback file is confirmed gone (404), quarantines
 * the sound out of play and rotation. Never touches the sound when storage
 * cannot be reached (exists returns null). */
export async function reconcileSoundPlayback(
  prisma: PrismaClient,
  sound: { id: string; mp3Key: string | null; flacKey: string | null },
  exists: (key: string) => Promise<boolean | null>,
  reason: string,
  at: Date = new Date(),
): Promise<ReconcileSoundPlaybackResult> {
  const [flac, mp3] = await Promise.all([
    sound.flacKey ? exists(sound.flacKey) : Promise.resolve(undefined),
    sound.mp3Key ? exists(sound.mp3Key) : Promise.resolve(undefined),
  ])
  if (flac === false && mp3 === true) {
    await prisma.sound.update({ where: { id: sound.id }, data: { flacKey: null } })
    return { outcome: 'repaired', clearedKey: 'flacKey' }
  }
  if (mp3 === false && flac === true) {
    await prisma.sound.update({ where: { id: sound.id }, data: { mp3Key: null } })
    return { outcome: 'repaired', clearedKey: 'mp3Key' }
  }
  const results = [flac, mp3].filter((v): v is boolean | null => v !== undefined)
  if (results.length > 0 && results.every((v) => v === false)) {
    const outcome = await quarantineUnplayableSound(prisma, sound.id, reason, at)
    return { outcome }
  }
  return { outcome: 'ok' }
}

/** Takes a sound whose audio file is missing out of play: marks it ERROR,
 * drops it from every radio rotation, and puts it back in the board's radio
 * audition queue (Admin → Moderation → Radio submissions) with the reason.
 * Stops after UNPLAYABLE_HOURLY_LIMIT in an hour so a storage outage can't
 * take the whole catalogue down. */
export async function quarantineUnplayableSound(
  prisma: PrismaClient,
  soundId: string,
  reason: string,
  at: Date = new Date(),
): Promise<QuarantineResult> {
  const sound = await prisma.sound.findUnique({
    where: { id: soundId },
    select: {
      id: true,
      unplayableAt: true,
      channelId: true,
      channel: { select: { userId: true } },
    },
  })
  if (!sound) return 'not-found'
  if (sound.unplayableAt) return 'already'
  const recent = await prisma.sound.count({
    where: { unplayableAt: { gte: new Date(at.getTime() - 60 * 60 * 1000) } },
  })
  if (recent >= UNPLAYABLE_HOURLY_LIMIT) return 'throttled'

  const pending = await prisma.radioTrackSubmissionItem.findFirst({
    where: { soundId, status: 'PENDING' },
    select: { id: true },
  })
  await prisma.$transaction([
    prisma.sound.update({
      where: { id: soundId },
      data: { status: 'ERROR', processingError: reason, unplayableAt: at },
    }),
    prisma.curatedRotationItem.deleteMany({ where: { soundId } }),
    ...(pending
      ? []
      : [
          prisma.radioTrackSubmissionBatch.create({
            data: {
              submitterId: sound.channel.userId,
              channelId: sound.channelId,
              note: reason,
              items: { create: [{ soundId, positionInBatch: 0 }] },
            },
          }),
        ]),
  ])
  return 'quarantined'
}
