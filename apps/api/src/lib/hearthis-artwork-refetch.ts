// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

/** A bundled artwork preset, e.g. `/artwork/artwork-05.webp`. */
const PRESET_BANNER = /\/artwork-\d{1,3}\.(?:webp|png|jpe?g|svg)(?:\?|#|$)/i

/** True when a sound shows no artwork of its own: no banner, or a preset. */
export function hasPlaceholderBanner(bannerUrl: string | null | undefined): boolean {
  const url = bannerUrl?.trim()
  return !url || PRESET_BANNER.test(url)
}

export type RefetchCandidate = {
  id: string
  title: string
  bannerUrl: string | null
  embedSourceUrl: string | null
}

export type RefetchPlanRow = {
  soundId: string
  title: string
  from: string | null
  to: string
}

/** Sounds with a hearthis.at page and only a placeholder banner, paired with
 * the artwork URL hearthis.at serves now. Sounds hearthis.at has no art for,
 * or whose lookup failed, are left out. */
export function planArtworkRefetch(
  candidates: RefetchCandidate[],
  artworkBySoundId: Map<string, string | null>,
): { updates: RefetchPlanRow[]; skipped: string[] } {
  const updates: RefetchPlanRow[] = []
  const skipped: string[] = []
  for (const sound of candidates) {
    if (!sound.embedSourceUrl || !hasPlaceholderBanner(sound.bannerUrl)) continue
    const art = artworkBySoundId.get(sound.id)
    if (!art) {
      skipped.push(sound.title)
      continue
    }
    updates.push({ soundId: sound.id, title: sound.title, from: sound.bannerUrl, to: art })
  }
  return { updates, skipped }
}
