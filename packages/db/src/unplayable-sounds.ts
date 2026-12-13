// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@prisma/client'

/** More missing files than this in one hour reads as a storage outage (an
 * empty MinIO mount), not broken tracks, so nothing more is taken down. */
export const UNPLAYABLE_HOURLY_LIMIT = 25

export type QuarantineResult = 'quarantined' | 'already' | 'not-found' | 'throttled'

/** The storage keys a listener or the radio plays a sound from. */
export function soundPlaybackKeys(sound: {
  mp3Key: string | null
  flacKey: string | null
}): string[] {
  return [sound.mp3Key, sound.flacKey].filter((key): key is string => Boolean(key))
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
