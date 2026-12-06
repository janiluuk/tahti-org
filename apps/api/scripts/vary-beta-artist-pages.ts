// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>
/**
 * Gives each @beta.tahti.live artist a distinct, professional-looking page
 * layout and swaps some of their cover art to the bundled artwork presets
 * (artwork-01…16.webp) so the demo catalog no longer reads as one repeated
 * look. Also rotates User.avatarUrl onto those presets (abstract art, not
 * photos) so beta profile pics diverge instead of sharing initials.
 *
 * Per artist (by stable username order):
 *   - user: avatarUrl from a rotated preset; avatarKey cleared so URL wins
 *   - channel: galleryMode, slideshowImages, visualPreset, headerStyle,
 *     brandAccentPreset, colorSchemeJson, videoBackgroundUrl,
 *     pageLayoutJson, nowPlayingOverlayStyle, artistBlockVisibilityJson,
 *     backgroundVisualPreset (every other artist gets BLOOM)
 *   - releases / archive sounds: artworkUrl / bannerUrl from a rotated
 *     preset (keeps MinIO keys for originals; public URL wins when set)
 *
 * Dry run by default. --apply writes.
 *
 *   tsx apps/api/scripts/vary-beta-artist-pages.ts
 *   tsx apps/api/scripts/vary-beta-artist-pages.ts --apply
 */

import { prisma } from '@tahti/db'
import {
  BRAND_ACCENT_PRESETS,
  CHANNEL_GALLERY_MODES,
  DEFAULT_COLOR_SCHEME,
  VISUAL_PRESETS,
  type ChannelGalleryMode,
  type VisualPreset,
} from '@tahti/shared'
import {
  VARY_BETA_PRESET_COUNT,
  varyBetaAvatarPresetUrl,
  varyBetaPresetUrl,
} from '../src/lib/vary-beta-artwork-presets.js'

const PRESET_COUNT = VARY_BETA_PRESET_COUNT
const APPLY = process.argv.includes('--apply')

/** Skip NONE so every beta page shows a gallery treatment. */
const GALLERY_MODES = CHANNEL_GALLERY_MODES.filter((m) => m !== 'NONE') as ChannelGalleryMode[]

const HEADER_STYLES = ['GRADIENT', 'SOLID'] as const

const OVERLAY_STYLES = ['classic', 'centered', 'minimal', 'edge'] as const

type LayoutItem = { id: string; type: string; visible: boolean }

type PageStyle = {
  id: string
  items: LayoutItem[]
  visualPreset: VisualPreset
  headerStyle: (typeof HEADER_STYLES)[number]
  brandAccentPreset: string
  colorScheme: {
    accent: string
    highlight: string
    bg: string
    text: string
    muted: string
  }
  blocks: Record<string, boolean>
}

/** Mirrors tahti-web channelLayoutPresets + distinct artist-block visibility
 * so each beta page differs in structure, not only hue. */
const PAGE_STYLES: PageStyle[] = [
  {
    id: 'subtle',
    items: [
      { id: 'hero', type: 'hero', visible: true },
      { id: 'about', type: 'about', visible: true },
      { id: 'sound', type: 'sound', visible: true },
      { id: 'subscribe', type: 'subscribe', visible: false },
      { id: 'links', type: 'links', visible: false },
      { id: 'stats', type: 'stats', visible: true },
      { id: 'headerStats', type: 'headerStats', visible: true },
    ],
    visualPreset: 'MINIMAL',
    headerStyle: 'SOLID',
    brandAccentPreset: 'deep',
    colorScheme: {
      accent: '#94A3B8',
      highlight: '#CBD5E1',
      bg: '#0B0F14',
      text: '#E8EEF5',
      muted: '#64748B',
    },
    blocks: {
      releases: true,
      tracks: true,
      latest: true,
      feed: false,
      news: false,
      player: true,
      bio: true,
      shows: false,
      gallery: true,
    },
  },
  {
    id: 'stage',
    items: [
      { id: 'hero', type: 'hero', visible: true },
      { id: 'subscribe', type: 'subscribe', visible: true },
      { id: 'sound', type: 'sound', visible: true },
      { id: 'about', type: 'about', visible: true },
      { id: 'links', type: 'links', visible: false },
      { id: 'stats', type: 'stats', visible: true },
      { id: 'headerStats', type: 'headerStats', visible: true },
    ],
    visualPreset: 'AURORA',
    headerStyle: 'GRADIENT',
    brandAccentPreset: 'aurora',
    colorScheme: {
      accent: '#22D3EE',
      highlight: '#A78BFA',
      bg: '#0B1220',
      text: '#F8FAFC',
      muted: '#64748B',
    },
    blocks: {
      releases: true,
      tracks: true,
      latest: false,
      feed: true,
      news: true,
      player: true,
      bio: true,
      shows: true,
      gallery: false,
    },
  },
  {
    id: 'archive',
    items: [
      { id: 'sound', type: 'sound', visible: true },
      { id: 'hero', type: 'hero', visible: true },
      { id: 'about', type: 'about', visible: true },
      { id: 'subscribe', type: 'subscribe', visible: true },
      { id: 'links', type: 'links', visible: true },
      { id: 'stats', type: 'stats', visible: true },
      { id: 'headerStats', type: 'headerStats', visible: true },
    ],
    visualPreset: 'WAVEFORM_BARS',
    headerStyle: 'GRADIENT',
    brandAccentPreset: 'coral',
    colorScheme: {
      accent: '#F97316',
      highlight: '#FBBF24',
      bg: '#120B08',
      text: '#FFF7ED',
      muted: '#9A3412',
    },
    blocks: {
      releases: true,
      tracks: true,
      latest: true,
      feed: true,
      news: false,
      player: true,
      bio: true,
      shows: false,
      gallery: true,
    },
  },
  {
    id: 'tahti',
    items: [
      { id: 'hero', type: 'hero', visible: true },
      { id: 'subscribe', type: 'subscribe', visible: true },
      { id: 'sound', type: 'sound', visible: true },
      { id: 'about', type: 'about', visible: true },
      { id: 'links', type: 'links', visible: false },
      { id: 'stats', type: 'stats', visible: true },
      { id: 'headerStats', type: 'headerStats', visible: true },
    ],
    visualPreset: 'WAVEFORM_BARS',
    headerStyle: 'SOLID',
    brandAccentPreset: 'violet',
    colorScheme: {
      accent: '#FFB020',
      highlight: '#35D6C4',
      bg: '#0A0E1A',
      text: '#F5F7FC',
      muted: '#64748B',
    },
    blocks: {
      releases: true,
      tracks: true,
      latest: true,
      feed: true,
      news: true,
      player: true,
      bio: true,
      shows: true,
      gallery: true,
    },
  },
  {
    id: 'particles',
    items: [
      { id: 'hero', type: 'hero', visible: true },
      { id: 'sound', type: 'sound', visible: true },
      { id: 'about', type: 'about', visible: true },
      { id: 'links', type: 'links', visible: true },
      { id: 'subscribe', type: 'subscribe', visible: false },
      { id: 'stats', type: 'stats', visible: false },
      { id: 'headerStats', type: 'headerStats', visible: true },
    ],
    visualPreset: 'PARTICLE_FIELD',
    headerStyle: 'GRADIENT',
    brandAccentPreset: 'rose',
    colorScheme: {
      accent: '#F472B6',
      highlight: '#8B5CF6',
      bg: '#14081A',
      text: '#FDF4FF',
      muted: '#86198F',
    },
    blocks: {
      releases: false,
      tracks: true,
      latest: true,
      feed: false,
      news: true,
      player: true,
      bio: true,
      shows: true,
      gallery: true,
    },
  },
  {
    id: 'ripple',
    items: [
      { id: 'about', type: 'about', visible: true },
      { id: 'hero', type: 'hero', visible: true },
      { id: 'sound', type: 'sound', visible: true },
      { id: 'subscribe', type: 'subscribe', visible: true },
      { id: 'links', type: 'links', visible: false },
      { id: 'stats', type: 'stats', visible: true },
      { id: 'headerStats', type: 'headerStats', visible: false },
    ],
    visualPreset: 'WATER_RIPPLE',
    headerStyle: 'SOLID',
    brandAccentPreset: 'mint',
    colorScheme: {
      accent: '#3FE07A',
      highlight: '#22D3EE',
      bg: '#06140F',
      text: '#ECFDF5',
      muted: '#047857',
    },
    blocks: {
      releases: true,
      tracks: false,
      latest: true,
      feed: true,
      news: false,
      player: true,
      bio: true,
      shows: false,
      gallery: false,
    },
  },
]

const presetUrl = varyBetaPresetUrl
const avatarPresetUrlForIndex = varyBetaAvatarPresetUrl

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
    styleId: string
    galleryMode: ChannelGalleryMode
    visualPreset: VisualPreset
    headerStyle: (typeof HEADER_STYLES)[number]
    brandAccent: string
    overlayStyle: (typeof OVERLAY_STYLES)[number]
    bloom: boolean
    coverPreset: number
    avatarPreset: number
    releaseCovers: number
    soundCovers: number
  }> = []

  for (let i = 0; i < artists.length; i++) {
    const artist = artists[i]!
    const channel = artist.channel!
    const style = PAGE_STYLES[i % PAGE_STYLES.length]!
    const galleryMode = GALLERY_MODES[i % GALLERY_MODES.length]!
    // Prefer the style's visual when set; otherwise fall through the full list
    // so artists beyond the style count still diverge.
    const visualPreset = style.visualPreset ?? VISUAL_PRESETS[i % VISUAL_PRESETS.length]!
    const headerStyle = style.headerStyle
    const accent =
      BRAND_ACCENT_PRESETS.find((a) => a.id === style.brandAccentPreset) ??
      BRAND_ACCENT_PRESETS[i % BRAND_ACCENT_PRESETS.length]!
    const overlayStyle = OVERLAY_STYLES[i % OVERLAY_STYLES.length]!
    const bloom = i % 2 === 1
    const primaryCover = presetUrl(i + 1)
    const avatarUrl = avatarPresetUrlForIndex(i)
    const slides = slideshowFor(i)
    const colorSchemeJson = JSON.stringify({
      ...DEFAULT_COLOR_SCHEME,
      ...style.colorScheme,
      accent: style.colorScheme.accent || accent.accent,
      highlight: style.colorScheme.highlight || accent.highlight,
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
      await prisma.user.update({
        where: { id: artist.id },
        data: {
          avatarKey: null,
          avatarUrl,
        },
      })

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
          pageLayoutJson: JSON.stringify(style.items),
          nowPlayingOverlayStyle: overlayStyle,
          artistBlockVisibilityJson: JSON.stringify(style.blocks),
          backgroundVisualPreset: bloom ? 'BLOOM' : null,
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
      styleId: style.id,
      galleryMode,
      visualPreset,
      headerStyle,
      brandAccent: accent.id,
      overlayStyle,
      bloom,
      coverPreset: (i % PRESET_COUNT) + 1,
      avatarPreset: ((i + Math.floor(PRESET_COUNT / 2)) % PRESET_COUNT) + 1,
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
