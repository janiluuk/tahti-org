// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { absoluteArtworkUrl } from '@tahti/db'

export const VARY_BETA_PRESET_COUNT = 16

export function varyBetaPresetUrl(index1Based: number): string {
  const n = ((index1Based - 1) % VARY_BETA_PRESET_COUNT) + 1
  return absoluteArtworkUrl(`/artwork-presets/artwork-${String(n).padStart(2, '0')}.webp`)
}

/** Avatar offset so the profile pic is not the same tile as the hero cover. */
export function varyBetaAvatarPresetUrl(artistIndex0: number): string {
  return varyBetaPresetUrl(artistIndex0 + 1 + Math.floor(VARY_BETA_PRESET_COUNT / 2))
}
