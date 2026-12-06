// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { resolveReleaseArtworkUrl } from './release-artwork.js'

const TRACK_PATH = /^\/t\/([^/?#]+)/
const RELEASE_PATH = /^\/r\/([^/?#]+)/
const STUDIO_SOUND_PATH = /^\/studio\/sounds\/([^/?#]+)/
const DASHBOARD_SOUND_PATH = /^\/dashboard\/sound\/([^/?#]+)/
const PARTY_PATH = /^\/party\/([^/?#]+)/

type NotificationRow = {
  imageUrl: string | null
  url: string | null
}

/** Fills missing `imageUrl` from the linked track, release or listening
 * party when the notification URL encodes one. Stored covers win. */
export async function attachNotificationImages<T extends NotificationRow>(
  prisma: PrismaClient,
  notifications: T[],
): Promise<T[]> {
  const trackIds = new Set<string>()
  const releaseSlugs = new Set<string>()
  const partyIds = new Set<string>()

  for (const n of notifications) {
    if (n.imageUrl || !n.url) continue
    const path = n.url.split('?')[0] ?? ''
    const track =
      path.match(TRACK_PATH)?.[1] ??
      path.match(STUDIO_SOUND_PATH)?.[1] ??
      path.match(DASHBOARD_SOUND_PATH)?.[1]
    if (track) {
      trackIds.add(track)
      continue
    }
    const release = path.match(RELEASE_PATH)?.[1]
    if (release) {
      releaseSlugs.add(release)
      continue
    }
    const party = path.match(PARTY_PATH)?.[1]
    if (party) partyIds.add(party)
  }

  if (trackIds.size === 0 && releaseSlugs.size === 0 && partyIds.size === 0) {
    return notifications
  }

  const [sounds, releases, parties] = await Promise.all([
    trackIds.size
      ? prisma.sound.findMany({
          where: { id: { in: [...trackIds] } },
          select: { id: true, bannerUrl: true },
        })
      : Promise.resolve([]),
    releaseSlugs.size
      ? prisma.release.findMany({
          where: { smartLinkSlug: { in: [...releaseSlugs] } },
          select: { smartLinkSlug: true, artworkUrl: true, artworkKey: true },
        })
      : Promise.resolve([]),
    partyIds.size
      ? prisma.listeningParty.findMany({
          where: { id: { in: [...partyIds] } },
          select: {
            id: true,
            release: { select: { artworkUrl: true, artworkKey: true } },
          },
        })
      : Promise.resolve([]),
  ])

  const soundCover = new Map(
    sounds.filter((s) => s.bannerUrl).map((s) => [s.id, s.bannerUrl as string]),
  )
  const releaseCover = new Map<string, string>()
  await Promise.all(
    releases.map(async (r) => {
      const url = await resolveReleaseArtworkUrl(r)
      if (url) releaseCover.set(r.smartLinkSlug, url)
    }),
  )
  const partyCover = new Map<string, string>()
  await Promise.all(
    parties.map(async (p) => {
      const url = await resolveReleaseArtworkUrl(p.release)
      if (url) partyCover.set(p.id, url)
    }),
  )

  return notifications.map((n) => {
    if (n.imageUrl || !n.url) return n
    const path = n.url.split('?')[0] ?? ''
    const track =
      path.match(TRACK_PATH)?.[1] ??
      path.match(STUDIO_SOUND_PATH)?.[1] ??
      path.match(DASHBOARD_SOUND_PATH)?.[1]
    if (track) {
      const imageUrl = soundCover.get(track) ?? null
      return imageUrl ? { ...n, imageUrl } : n
    }
    const release = path.match(RELEASE_PATH)?.[1]
    if (release) {
      const imageUrl = releaseCover.get(release) ?? null
      return imageUrl ? { ...n, imageUrl } : n
    }
    const party = path.match(PARTY_PATH)?.[1]
    if (party) {
      const imageUrl = partyCover.get(party) ?? null
      return imageUrl ? { ...n, imageUrl } : n
    }
    return n
  })
}
