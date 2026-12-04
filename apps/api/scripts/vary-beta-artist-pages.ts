// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>
/**
 * Gives each @beta.tahti.live artist a distinct, professional-looking page
 * layout and swaps some of their cover art to the bundled artwork presets
 * (artwork-01…16.webp) so the demo catalog no longer reads as one repeated
 * look.
 *
 * Per artist (by stable username order):
 *   - channel: galleryMode, slideshowImages, visualPreset, headerStyle,
 *     brandAccentPreset, colorSchemeJson, videoBackgroundUrl
 *   - releases / archive sounds: artworkUrl / bannerUrl from a rotated
 *     preset (keeps MinIO keys for originals; public URL wins when set)
 *
 * Dry run by default. --apply writes.
 *
 *   tsx apps/api/scripts/vary-beta-artist-pages.ts
 *   tsx apps/api/scripts/vary-beta-artist-pages.ts --apply
 */

import { absoluteArtworkUrl, prisma } from '@tahti/db'
import {
  BRAND_ACCENT_PRESETS,
  CHANNEL_GALLERY_MODES,
  DEFAULT_COLOR_SCHEME,
  VISUAL_PRESETS,
  type ChannelGalleryMode,
  type VisualPreset,
} from '@tahti/shared'

const PRESET_COUNT = 16
const APPLY = process.argv.includes('--apply')

/** Skip NONE so every beta page shows a gallery treatment. */
const GALLERY_MODES = CHANNEL_GALLERY_MODES.filter((m) => m !== 'NONE') as ChannelGalleryMode[]

const HEADER_STYLES = ['GRADIENT', 'SOLID'] as const

function presetUrl(index1Based: number): string {
  const n = ((index1Based - 1) % PRESET_COUNT) + 1
  return absoluteArtworkUrl(`/artwork-presets/artwork-${String(n).padStart(2, '0')}.webp`)
}

function slideshowFor(artistIndex: number): string[] {
  return [0, 1, 2, 3].map((offset) => presetUrl(artistIndex + 1 + offset * 3))
}

async function main() {
  const artists = await prisma.user.findMany({
    where: { email: { endsWith: '@beta.tahti.live' }, channel: { isNot: null } },
    include: { channel: true },
    orderBy: { username: 'asc' },
  })
  if (artists.length === 0) throw new Error('No @beta.tahti.live artists found')

  const plan: Array<{
    username: string
    galleryMode: ChannelGalleryMode
    visualPreset: VisualPreset
    headerStyle: (typeof HEADER_STYLES)[number]
    brandAccent: string
    coverPreset: number
    releaseCovers: number
    soundCovers: number
  }> = []

  for (let i = 0; i < artists.length; i++) {
    const artist = artists[i]!
    const channel = artist.channel!
    const galleryMode = GALLERY_MODES[i % GALLERY_MODES.length]!
    const visualPreset = VISUAL_PRESETS[i % VISUAL_PRESETS.length]!
    const headerStyle = HEADER_STYLES[i % HEADER_STYLES.length]!
    const accent = BRAND_ACCENT_PRESETS[i % BRAND_ACCENT_PRESETS.length]!
    const primaryCover = presetUrl(i + 1)
    const slides = slideshowFor(i)
    const colorSchemeJson = JSON.stringify({
      ...DEFAULT_COLOR_SCHEME,
      accent: accent.accent,
      highlight: accent.highlight,
    })

    const releases = await prisma.release.findMany({
      where: { userId: artist.id },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    })
    const sounds = await prisma.sound.findMany({
      where: { channelId: channel.id },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    })

    if (APPLY) {
      await prisma.channel.update({
        where: { id: channel.id },
        data: {
          galleryMode,
          slideshowImages: slides,
          visualPreset,
          headerStyle,
          brandAccentPreset: accent.id,
          colorSchemeJson,
          videoBackgroundUrl: primaryCover,
        },
      })

      for (let r = 0; r < releases.length; r++) {
        // Clear artworkKey so resolveReleaseArtwork serves artworkUrl
        // (key wins over URL when both are set).
        await prisma.release.update({
          where: { id: releases[r]!.id },
          data: {
            artworkKey: null,
            artworkUrl: presetUrl(i + 1 + r),
            slideshowImages: [presetUrl(i + 1 + r), presetUrl(i + 5 + r)],
            galleryMode: GALLERY_MODES[(i + r) % GALLERY_MODES.length],
          },
        })
      }

      for (let s = 0; s < sounds.length; s++) {
        // Every other sound keeps whatever it had; others get a preset so
        // the profile track grid mixes real/generated with the new set.
        if (s % 2 === 1) continue
        await prisma.sound.update({
          where: { id: sounds[s]!.id },
          data: { bannerUrl: presetUrl(i + 1 + Math.floor(s / 2)) },
        })
      }
    }

    plan.push({
      username: artist.username!,
      galleryMode,
      visualPreset,
      headerStyle,
      brandAccent: accent.id,
      coverPreset: (i % PRESET_COUNT) + 1,
      releaseCovers: releases.length,
      soundCovers: Math.ceil(sounds.length / 2),
    })
  }

  console.log(
    JSON.stringify(
      {
        dryRun: !APPLY,
        artists: plan.length,
        plan,
      },
      null,
      2,
    ),
  )
  if (!APPLY) console.log('DRY RUN: nothing written. Add --apply to write.')
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
