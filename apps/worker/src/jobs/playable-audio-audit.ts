// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { quarantineUnplayableSound, soundPlaybackKeys } from '@tahti/db'
import { objectExists } from '../lib/minio.js'

export const MISSING_AUDIO_REASON =
  'Audio file missing from storage (404) — re-upload before it can play again'

const CONCURRENCY = 8
/** Above this share of missing files the storage itself is suspect. */
const OUTAGE_SHARE = 0.2
const OUTAGE_MIN = 10

export type PlayableAudioAuditResult = {
  checked: number
  missing: number
  quarantined: number
  skippedAsOutage: boolean
}

/** Hourly: asks storage for every ready track's playback files and takes a
 * track whose file is gone out of play (see quarantineUnplayableSound).
 * Radio rotation tracks are checked first. When many files are missing at
 * once it is treated as a storage outage and nothing is taken down. */
export async function processPlayableAudioAuditJob(
  prisma: PrismaClient,
  exists: (key: string) => Promise<boolean | null> = objectExists,
): Promise<PlayableAudioAuditResult> {
  const rotation = await prisma.curatedRotationItem.findMany({ select: { soundId: true } })
  const first = new Set(rotation.map((row) => row.soundId))
  const sounds = await prisma.sound.findMany({
    where: {
      status: 'READY',
      unplayableAt: null,
      OR: [{ mp3Key: { not: null } }, { flacKey: { not: null } }],
    },
    select: { id: true, mp3Key: true, flacKey: true },
  })
  sounds.sort((a, b) => Number(first.has(b.id)) - Number(first.has(a.id)))

  const missing: string[] = []
  let index = 0
  const worker = async () => {
    while (index < sounds.length) {
      const sound = sounds[index++]!
      const found = await Promise.all(soundPlaybackKeys(sound).map((key) => exists(key)))
      if (found.some((value) => value === false)) missing.push(sound.id)
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))

  const outage = missing.length >= OUTAGE_MIN && missing.length > sounds.length * OUTAGE_SHARE
  if (outage) {
    console.error(
      `[playable-audio-audit] ALERT: ${missing.length}/${sounds.length} playback files missing; storage may be down, nothing taken out of play`,
    )
    return {
      checked: sounds.length,
      missing: missing.length,
      quarantined: 0,
      skippedAsOutage: true,
    }
  }
  let quarantined = 0
  for (const soundId of missing) {
    const result = await quarantineUnplayableSound(prisma, soundId, MISSING_AUDIO_REASON)
    if (result === 'quarantined') quarantined++
    if (result === 'throttled') break
  }
  if (missing.length > 0) {
    console.warn(
      `[playable-audio-audit] ${quarantined} track(s) taken out of play for missing audio: ${missing.join(', ')}`,
    )
  }
  return { checked: sounds.length, missing: missing.length, quarantined, skippedAsOutage: false }
}
