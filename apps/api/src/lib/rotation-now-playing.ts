// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

export type RotationNowPlaying = {
  soundId: string | null
  title: string | null
}

/**
 * Index of the on-air entry in a curated rotation. Matches by sound id when
 * the poller recorded one, so two tracks sharing a title cannot be confused;
 * falls back to the title for channels synced before the id was stored, or
 * when the recorded sound has since left the rotation.
 */
export function findNowPlayingRotationIndex(
  items: readonly { sound: { id: string; title: string } }[],
  nowPlaying: RotationNowPlaying,
): number {
  if (nowPlaying.soundId) {
    const byId = items.findIndex((item) => item.sound.id === nowPlaying.soundId)
    if (byId !== -1) return byId
  }
  if (!nowPlaying.title) return -1
  return items.findIndex((item) => item.sound.title === nowPlaying.title)
}
