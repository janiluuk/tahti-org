// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { quarantineUnplayableSound } from '@tahti/db'
import { objectExists } from '../lib/minio.js'

export const MISSING_AUDIO_REASON =
  'Audio file missing from storage (404) — re-upload before it can play again'

const CONCURRENCY = 8
/** Above this share of missing files (or when zero files exist at all) the
 * storage itself is suspect and nothing is taken down. */
const OUTAGE_SHARE = 0.5
const OUTAGE_MIN = 20

export type PlayableAudioAuditResult = {
  checked: number
  missing: number
  repaired: number
  quarantined: number
  skippedAsOutage: boolean
}

/** Hourly: asks storage for every ready track's playback files and takes a
 * track whose file is gone out of play (see quarantineUnplayableSound).
 * When a track has both flac and mp3 and only one is missing, drops the dead
 * key so playback immediately uses the live file. Radio rotation tracks are
 * checked first. When most/all files vanish at once it is treated as a storage
 * outage and nothing is taken down. */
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
  const repairs: Array<{ id: string; clear: 'flacKey' | 'mp3Key' }> = []
  let existingCount = 0
  let index = 0
  const worker = async () => {
    while (index < sounds.length) {
      const sound = sounds[index++]!
      const [flac, mp3] = await Promise.all([
        sound.flacKey ? exists(sound.flacKey) : Promise.resolve(undefined),
        sound.mp3Key ? exists(sound.mp3Key) : Promise.resolve(undefined),
      ])
      if (flac === true || mp3 === true) existingCount++
      if (flac === false && mp3 === true) {
        repairs.push({ id: sound.id, clear: 'flacKey' })
      } else if (mp3 === false && flac === true) {
        repairs.push({ id: sound.id, clear: 'mp3Key' })
      } else {
        const results = [flac, mp3].filter((v): v is boolean | null => v !== undefined)
        if (results.length > 0 && results.every((v) => v === false)) {
          missing.push(sound.id)
        }
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))

  const allGone = existingCount === 0 && missing.length >= 3
  const outage =
    allGone || (missing.length >= OUTAGE_MIN && missing.length > sounds.length * OUTAGE_SHARE)
  if (outage) {
    console.error(
      `[playable-audio-audit] ALERT: ${missing.length}/${sounds.length} playback files missing; storage may be down, nothing taken out of play`,
    )
    return {
      checked: sounds.length,
      missing: missing.length,
      repaired: 0,
      quarantined: 0,
      skippedAsOutage: true,
    }
  }
  let repaired = 0
  for (const repair of repairs) {
    await prisma.sound.update({
      where: { id: repair.id },
      data: repair.clear === 'flacKey' ? { flacKey: null } : { mp3Key: null },
    })
    repaired++
  }
  let quarantined = 0
  for (const soundId of missing) {
    const result = await quarantineUnplayableSound(prisma, soundId, MISSING_AUDIO_REASON)
    if (result === 'quarantined') quarantined++
    if (result === 'throttled') break
  }
  if (repaired > 0) {
    console.warn(
      `[playable-audio-audit] repaired ${repaired} track(s) by clearing a missing secondary/primary key`,
    )
  }
  if (missing.length > 0) {
    console.warn(
      `[playable-audio-audit] ${quarantined} track(s) taken out of play for missing audio: ${missing.join(', ')}`,
    )
  }
  return {
    checked: sounds.length,
    missing: missing.length,
    repaired,
    quarantined,
    skippedAsOutage: false,
  }
}
