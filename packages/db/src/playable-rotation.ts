// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { Prisma } from '@prisma/client'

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
