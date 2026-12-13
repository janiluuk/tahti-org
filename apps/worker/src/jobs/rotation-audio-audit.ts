// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { playableRotationSoundWhere, quarantineUnplayableSound } from '@tahti/db'
import { objectExists } from '../lib/minio.js'
import { MISSING_AUDIO_REASON } from './playable-audio-audit.js'

const CONCURRENCY = 8
/** With fewer missing files than this nothing is treated as a storage outage. */
const OUTAGE_MIN = 3

export type RotationAudioAuditResult = {
  checked: number
  missing: number
  repaired: number
  quarantined: number
  removedNotPlayable: number
  skippedAsOutage: boolean
}

/** Every 10 minutes: checks only the sounds that sit in a rotation, so a track
 * whose file vanishes leaves the rotation within minutes instead of at the next
 * hourly sweep. Rotation rows whose sound is no longer playable (made private,
 * errored, quarantined) are dropped too. A storage outage (most files missing
 * at once) takes nothing out of rotation. */
export async function processRotationAudioAuditJob(
  prisma: PrismaClient,
  exists: (key: string) => Promise<boolean | null> = objectExists,
): Promise<RotationAudioAuditResult> {
  const removed = await prisma.curatedRotationItem.deleteMany({
    where: { sound: { NOT: playableRotationSoundWhere } },
  })
  if (removed.count > 0) {
    console.warn(
      `[rotation-audio-audit] removed ${removed.count} rotation item(s) whose sound is no longer playable`,
    )
  }

  const sounds = await prisma.sound.findMany({
    where: { curatedRotationItems: { some: {} }, ...playableRotationSoundWhere },
    select: { id: true, mp3Key: true, flacKey: true },
  })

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

  const outage =
    missing.length >= OUTAGE_MIN && (existingCount === 0 || missing.length * 2 > sounds.length)
  if (outage) {
    console.error(
      `[rotation-audio-audit] ALERT: ${missing.length}/${sounds.length} rotation files missing; storage may be down, nothing taken out of rotation`,
    )
    return {
      checked: sounds.length,
      missing: missing.length,
      repaired: 0,
      quarantined: 0,
      removedNotPlayable: removed.count,
      skippedAsOutage: true,
    }
  }

  for (const repair of repairs) {
    await prisma.sound.update({
      where: { id: repair.id },
      data: repair.clear === 'flacKey' ? { flacKey: null } : { mp3Key: null },
    })
  }

  let quarantined = 0
  for (const soundId of missing) {
    const result = await quarantineUnplayableSound(prisma, soundId, MISSING_AUDIO_REASON)
    if (result === 'quarantined') quarantined++
    if (result === 'throttled') break
  }
  if (missing.length > 0) {
    console.warn(
      `[rotation-audio-audit] ${quarantined} rotation track(s) taken out for missing audio: ${missing.join(', ')}`,
    )
  }

  return {
    checked: sounds.length,
    missing: missing.length,
    repaired: repairs.length,
    quarantined,
    removedNotPlayable: removed.count,
    skippedAsOutage: false,
  }
}
