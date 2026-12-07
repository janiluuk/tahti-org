// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyInstance, FastifyPluginAsync } from 'fastify'
import {
  RssFeedResponseSchema,
  PublicProfileViewSchema,
  UsernameParamSchema,
  soundPlaybackKey,
  openApiResponse,
  parseAvatarTheme,
  parseLogoPlacement,
  parseRouteParams,
  resolveColorScheme,
} from '@tahti/shared'
import { presignedGetUrl } from '../../lib/minio.js'
import { resolveReleaseArtwork } from '../../lib/release-artwork.js'
import { resolveCollectionCover } from '../../lib/collection-cover.js'
import { resolveChannelUrl } from '../../lib/channel-url.js'
import { resolvePublicLinkPage } from '../../lib/link-page.js'
import { serializePublicReleaseTrackStem } from '../../lib/release-track-stems.js'
import { config } from '../../config.js'
import { getCachedJson } from '../../lib/json-cache.js'
import { resolvePlaybackGateStatus } from '../../lib/purchase-tiers.js'
import { playbackGatePayload } from '../../lib/playback-url.js'
import { loadSoundEngagementCounts } from '../../lib/sound-engagement-counts.js'
import { stripeEnabled } from '../../lib/stripe.js'
import { fetchGuardedFeed, parseFeedItems } from '../../lib/rss-feed.js'
import { userName } from '../../lib/safe-names.js'
import { buildPublicChannelMetrics } from '../../lib/artist-stats.js'
import { publicCollectionItemCountSelect } from '../collections/helpers.js'

interface GatedTrack {
  playUrl: string | null
  accessMode?: 'FREE' | 'SUBSCRIBERS_ONLY' | 'PURCHASE'
  purchaseTierId?: string | null
  gate?: { reason: 'SUBSCRIBERS_ONLY' | 'PURCHASE'; tierId?: string } | null
  stems?: Array<{ playUrl?: string | null; audioUrl?: string | null }>
}

// Playback gating is resolved here (per-request, per-viewer) rather than
// inside buildPublicProfile — that function's result is cached and shared
// across every viewer (including via getCachedJson's in-flight promise
// dedup, which can hand the *same* object to concurrent requests on a
// cache miss), so the caller must pass in a deep clone rather than the
// cached object itself. Mutates the clone in place, nulling playUrl for
// anyone not entitled and attaching `gate` info the frontend can render a
// CTA from.
async function applyPlaybackGates(
  fastify: FastifyInstance,
  profile: { tracks?: unknown[]; releases?: Array<{ tracks?: unknown[] }> },
  artistUserId: string,
  viewerUserId: string | null,
) {
  const allTracks: GatedTrack[] = [
    ...((profile.tracks as GatedTrack[] | undefined) ?? []),
    ...(profile.releases ?? []).flatMap((r) => (r.tracks as GatedTrack[] | undefined) ?? []),
  ]
  await Promise.all(
    allTracks.map(async (track) => {
      if (!track.accessMode || track.accessMode === 'FREE' || !track.playUrl) return
      const status = await resolvePlaybackGateStatus(
        fastify.prisma,
        {
          artistUserId,
          accessMode: track.accessMode,
          purchaseTierId: track.purchaseTierId ?? null,
        },
        viewerUserId,
      )
      if (!status.allowed) {
        track.playUrl = null
        track.gate = playbackGatePayload(status)
        if (Array.isArray(track.stems)) {
          for (const stem of track.stems) {
            stem.playUrl = null
            stem.audioUrl = null
          }
        }
      }
    }),
  )
}

// M12: public artist profile at tahti.live/u/<username>
const publicProfileRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/v1/u/:username/profile',
    {
      schema: {
        tags: ['releases'],
        description: 'M12: public artist profile',
        response: openApiResponse(PublicProfileViewSchema, 'PublicProfile'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(UsernameParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { username } = routeParams

      const profile = await getCachedJson(`profile:public:${username}`, 20, () =>
        buildPublicProfile(fastify, username),
      )
      if (!profile) return reply.status(404).send({ error: 'Artist not found' })

      // Clone before touching anything — `profile` may be shared with a
      // concurrent request via getCachedJson's in-flight dedup.
      const { _internalArtistId, ...publicProfile } = structuredClone(profile)
      const viewerId = request.sessionUser?.id ?? null
      await applyPlaybackGates(fastify, publicProfile, _internalArtistId, viewerId)
      return reply.send(publicProfile)
    },
  )

  // GET /api/v1/u/:username/news — the artist's configured RSS/Atom feed,
  // parsed into a flat item list for the public channel page's "Latest
  // news" section. Never exposes the configured URL itself or fetch
  // failures — an unset or unreachable feed just renders no section.
  fastify.get(
    '/api/v1/u/:username/news',
    {
      schema: {
        tags: ['releases'],
        description: "Public: an artist's parsed news feed items",
        response: openApiResponse(RssFeedResponseSchema, 'ArtistRssFeed'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(UsernameParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { username } = routeParams

      const items = await getCachedJson(`profile:news:${username}`, 300, async () => {
        const user = await fastify.prisma.user.findUnique({
          where: { username },
          select: { newsFeedUrl: true, suspendedAt: true },
        })
        if (!user?.newsFeedUrl || user.suspendedAt) return []
        const result = await fetchGuardedFeed(user.newsFeedUrl)
        if (!result.ok) return []
        return parseFeedItems(result.xml)
      })
      return reply.send({ items })
    },
  )
}

async function buildPublicProfile(fastify: FastifyInstance, username: string) {
  const user = await fastify.prisma.user.findUnique({
    where: { username },
    select: {
      id: true,
      username: true,
      displayName: true,
      bio: true,
      fullBio: true,
      avatarUrl: true,
      avatarPosterUrl: true,
      avatarThemeJson: true,
      logoUrl: true,
      logoPlacement: true,
      backdropUrl: true,
      nameplateText: true,
      nameplateColor: true,
      socialLinks: true,
      linkPageJson: true,
      tipJarUrl: true,
      tier: true,
      countryCode: true,
      pronouns: true,
      defaultLocation: true,
      showJoinDate: true,
      isMember: true,
      showFollowers: true,
      showFollowing: true,
      showPlaysTotal: true,
      showPlaysToday: true,
      showPlaysYesterday: true,
      showDownloads: true,
      showPageHero: true,
      stripeConnectChargesEnabled: true,
      createdAt: true,
      suspendedAt: true,
      _count: { select: { artistFollowers: true, artistFollowing: true } },
      channel: {
        select: {
          id: true,
          slug: true,
          state: true,
          artistKind: true,
          visualPreset: true,
          visualSettingsJson: true,
          galleryMode: true,
          slideshowImages: true,
          headerStyle: true,
          brandAccentPreset: true,
          colorSchemeJson: true,
          videoBackgroundUrl: true,
          textLayerMode: true,
          textLayerText: true,
          textLayerAlign: true,
          slideshowPreset: true,
          slideshowIntervalSeconds: true,
          slideshowTransitionMs: true,
          slideshowAutoplay: true,
          usePlayerGradient: true,
          playerColorSchemeJson: true,
          useBackgroundGradient: true,
          backgroundColorSchemeJson: true,
          backgroundVisualPreset: true,
          backgroundVisualSettingsJson: true,
          nowPlayingOverlayStyle: true,
          nowPlayingOverlaySettingsJson: true,
          playerOverlayMode: true,
          playerOverlayText: true,
          playerOverlayAlign: true,
          channelLinksJson: true,
          storeEnabled: true,
          profileBackgroundClip: {
            select: { audioKey: true, renderStatus: true },
          },
        },
      },
      releases: {
        where: { state: 'PUBLISHED' },
        // Pinned first so the 24-row cap never drops an older pinned release
        // from the Stage showcase.
        orderBy: [{ pinnedAt: { sort: 'desc', nulls: 'last' } }, { releaseDate: 'desc' }],
        take: 24,
        select: {
          id: true,
          title: true,
          type: true,
          artworkUrl: true,
          artworkKey: true,
          releaseDate: true,
          description: true,
          smartLinkSlug: true,
          pinnedAt: true,
          tracks: {
            orderBy: { position: 'asc' },
            select: {
              id: true,
              position: true,
              title: true,
              durationSec: true,
              soundId: true,
              streamKey: true,
              stems: {
                where: { status: 'READY' },
                orderBy: { role: 'asc' },
                select: {
                  id: true,
                  role: true,
                  status: true,
                  durationSec: true,
                  sourceKey: true,
                  streamKey: true,
                },
              },
            },
          },
        },
      },
      fanTiers: {
        where: { active: true },
        orderBy: { position: 'asc' },
        select: { id: true, name: true, amountCents: true, description: true, perks: true },
      },
      purchaseTiers: {
        where: { active: true },
        orderBy: { position: 'asc' },
        select: { id: true, name: true, description: true, priceCents: true, priceOptional: true },
      },
      collections: {
        where: { isPublic: true },
        orderBy: [{ isFeatured: 'desc' }, { publicProfileOrder: 'asc' }, { createdAt: 'desc' }],
        take: 12,
        select: {
          id: true,
          slug: true,
          name: true,
          type: true,
          style: true,
          description: true,
          coverUrl: true,
          coverKey: true,
          isPublic: true,
          isFeatured: true,
          paletteJson: true,
          colorSchemeJson: true,
          _count: { select: publicCollectionItemCountSelect },
        },
      },
    },
  })

  // A suspended account's page is down, as search and the charts already
  // treat it.
  if (!user || user.suspendedAt) return null

  const channelSlug = user.channel?.slug ?? null

  // All READY, public sound items for the "Tracks" tab — a flat list of every
  // audio file the artist has, independent of whether it's part of a release.
  const allSounds = user.channel
    ? await fastify.prisma.sound.findMany({
        where: { channelId: user.channel.id, status: 'READY', isPublic: true },
        orderBy: [{ trackOrder: 'asc' }, { createdAt: 'desc' }],
        select: {
          id: true,
          title: true,
          artistName: true,
          credits: true,
          durationSec: true,
          bannerUrl: true,
          mp3Key: true,
          flacKey: true,
          pinnedAt: true,
          trackOrder: true,
          createdAt: true,
          accessMode: true,
          purchaseTierId: true,
          source: true,
          embedProvider: true,
          embedUri: true,
          contentType: true,
          genre: true,
          genreCustom: true,
          downloadsEnabled: true,
        },
      })
    : []
  const countsFor = await loadSoundEngagementCounts(
    fastify.prisma,
    allSounds.map((s) => s.id),
  )

  const soundIds = new Set<string>([
    ...user.releases.flatMap((r) =>
      r.tracks.map((t) => t.soundId).filter((id): id is string => Boolean(id)),
    ),
    ...allSounds.map((i) => i.id),
  ])

  // So the Tracks tab can link a standalone-looking track straight to the
  // formal Release it's actually part of, when it's part of one.
  const releaseSlugBySoundId = new Map<string, string>()
  for (const release of user.releases) {
    for (const t of release.tracks) {
      if (t.soundId) releaseSlugBySoundId.set(t.soundId, release.smartLinkSlug)
    }
  }

  const playUrlBySoundId = new Map<string, string | null>()
  const accessBySoundId = new Map<
    string,
    { accessMode: 'FREE' | 'SUBSCRIBERS_ONLY' | 'PURCHASE'; purchaseTierId: string | null }
  >()
  if (soundIds.size > 0) {
    const items = await fastify.prisma.sound.findMany({
      where: {
        id: { in: [...soundIds] },
        status: 'READY',
        channel: { userId: user.id },
      },
      select: { id: true, mp3Key: true, flacKey: true, accessMode: true, purchaseTierId: true },
    })
    await Promise.all(
      items.map(async (item) => {
        const key = soundPlaybackKey(item)
        playUrlBySoundId.set(item.id, key ? await presignedGetUrl(key, 3600) : null)
        accessBySoundId.set(item.id, {
          accessMode: item.accessMode,
          purchaseTierId: item.purchaseTierId,
        })
      }),
    )
  }

  const tracks = allSounds.map((item) => {
    const counts = countsFor(item.id)
    return {
      id: item.id,
      title: item.title,
      artistName: item.artistName,
      credits: item.credits,
      durationSec: item.durationSec,
      bannerUrl: item.bannerUrl,

      playUrl: playUrlBySoundId.get(item.id) ?? null,
      accessMode: item.accessMode,
      purchaseTierId: item.purchaseTierId,
      pinned: item.pinnedAt != null,
      pinnedAt: item.pinnedAt?.toISOString() ?? null,
      trackOrder: item.trackOrder,
      createdAt: item.createdAt.toISOString(),
      channelItemUrl: channelSlug
        ? resolveChannelUrl(channelSlug, { hash: `sound-item-${item.id}` })
        : null,
      releaseSlug: releaseSlugBySoundId.get(item.id) ?? null,
      // *_EMBED-sourced items have no audio file (rawKey/mp3Key/flacKey are all
      // null) — the Tracks tab needs these to render the same working embed
      // player collections already use, instead of a dead "no play button" row.
      source: item.source,
      embedProvider: item.embedProvider,
      embedUri: item.embedUri,
      contentType: item.contentType,
      // Profile track lists can be hundreds of rows; waveform peaks alone were
      // ~60% of yaniho's ~100 KB gzip profile. Clients fetch peaks with the
      // track detail (or synthesise) when a row needs a waveform.
      peaks: null,
      genre: item.genreCustom ?? item.genre,
      playCount: counts.playCount,
      likeCount: counts.likeCount,
      commentCount: counts.commentCount,
      downloadCount: counts.downloadCount,
      downloadsEnabled: item.downloadsEnabled,
    }
  })

  const releases = await Promise.all(
    user.releases.map(async (release) => ({
      ...release,
      pinned: release.pinnedAt != null,
      ...(await resolveReleaseArtwork(release)),
      tracks: await Promise.all(
        release.tracks.map(async (track) => {
          let playUrl: string | null = null
          if (track.soundId) {
            playUrl = playUrlBySoundId.get(track.soundId) ?? null
          } else if (track.streamKey) {
            playUrl = await presignedGetUrl(track.streamKey, 3600)
          }
          const access = track.soundId ? accessBySoundId.get(track.soundId) : null
          const canPlay = true
          return {
            id: track.id,
            position: track.position,
            title: track.title,
            durationSec: track.durationSec,
            soundId: track.soundId,
            playUrl,
            accessMode: access?.accessMode ?? 'FREE',
            purchaseTierId: access?.purchaseTierId ?? null,
            channelItemUrl:
              track.soundId && channelSlug
                ? resolveChannelUrl(channelSlug, { hash: `sound-item-${track.soundId}` })
                : null,
            stems: await Promise.all(
              track.stems.map((stem) => serializePublicReleaseTrackStem(stem, canPlay)),
            ),
          }
        }),
      ),
    })),
  )

  const bgClip = user.channel?.profileBackgroundClip
  const backgroundMusicUrl =
    bgClip?.renderStatus === 'READY' && bgClip.audioKey && !bgClip.audioKey.includes('/pending-')
      ? await presignedGetUrl(bgClip.audioKey, 3600)
      : null

  const trackPlays = tracks.reduce((sum, t) => sum + t.playCount, 0)
  const trackDownloads = tracks.reduce((sum, t) => sum + t.downloadCount, 0)
  const trackLikes = tracks.reduce((sum, t) => sum + t.likeCount, 0)
  const { metrics, totalsPlays, totalsDownloads } = await buildPublicChannelMetrics(
    fastify.prisma,
    user.id,
    {
      showPlaysTotal: user.showPlaysTotal,
      showPlaysToday: user.showPlaysToday,
      showPlaysYesterday: user.showPlaysYesterday,
      showDownloads: user.showDownloads,
    },
    { plays: trackPlays, downloads: trackDownloads },
  )

  return {
    // Internal-only — used by the route handler to resolve per-viewer playback
    // gates after this (viewer-agnostic, cached) payload is read back. Stripped
    // before the response is sent; never validated against the public schema.
    _internalArtistId: user.id,
    artist: {
      username: user.username,
      displayName: userName(user),
      bio: user.bio,
      fullBio: user.fullBio,
      avatarUrl: user.avatarUrl,
      avatarPosterUrl: user.avatarPosterUrl,
      avatarTheme: parseAvatarTheme(user.avatarThemeJson),
      logoUrl: user.logoUrl,
      logoPlacement: parseLogoPlacement(user.logoPlacement),
      backdropUrl: user.backdropUrl,
      nameplateText: user.nameplateText,
      nameplateColor: user.nameplateColor,
      socialLinks: user.socialLinks,
      tipJarUrl: user.tipJarUrl,
      tier: user.tier,
      countryCode: user.countryCode,
      pronouns: user.pronouns,
      defaultLocation: user.defaultLocation,
      joinDate: user.showJoinDate ? user.createdAt.toISOString() : null,
      isMember: user.isMember,
      followerCount: user.showFollowers ? user._count.artistFollowers : null,
      followingCount: user.showFollowing ? user._count.artistFollowing : null,
      showPageHero: user.showPageHero,
    },
    channel: user.channel
      ? {
          slug: user.channel.slug,
          state: user.channel.state,
          artistKind: user.channel.artistKind,
          visualPreset: user.channel.visualPreset,
          visualSettingsJson: user.channel.visualSettingsJson,
          galleryMode: user.channel.galleryMode,
          slideshowImages: user.channel.slideshowImages,
          headerStyle: user.channel.headerStyle,
          brandAccentPreset: user.channel.brandAccentPreset,
          colorSchemeJson: user.channel.colorSchemeJson,
          videoBackgroundUrl: user.channel.videoBackgroundUrl,
          textLayerMode: user.channel.textLayerMode,
          textLayerText: user.channel.textLayerText,
          textLayerAlign: user.channel.textLayerAlign,
          slideshowPreset: user.channel.slideshowPreset,
          slideshowIntervalSeconds: user.channel.slideshowIntervalSeconds,
          slideshowTransitionMs: user.channel.slideshowTransitionMs,
          slideshowAutoplay: user.channel.slideshowAutoplay,
          usePlayerGradient: user.channel.usePlayerGradient,
          playerColorSchemeJson: user.channel.playerColorSchemeJson,
          useBackgroundGradient: user.channel.useBackgroundGradient,
          backgroundColorSchemeJson: user.channel.backgroundColorSchemeJson,
          backgroundVisualPreset: user.channel.backgroundVisualPreset,
          backgroundVisualSettingsJson: user.channel.backgroundVisualSettingsJson,
          nowPlayingOverlayStyle: user.channel.nowPlayingOverlayStyle,
          nowPlayingOverlaySettingsJson: user.channel.nowPlayingOverlaySettingsJson,
          playerOverlayMode: user.channel.playerOverlayMode,
          playerOverlayText: user.channel.playerOverlayText,
          playerOverlayAlign: user.channel.playerOverlayAlign,
          channelLinksJson: user.channel.channelLinksJson,
        }
      : null,
    releases,
    tracks,
    totals: {
      ...(totalsPlays !== undefined ? { plays: totalsPlays } : {}),
      likes: trackLikes,
      ...(totalsDownloads !== undefined ? { downloads: totalsDownloads } : {}),
    },
    metrics,
    fanTiers: user.fanTiers,
    purchaseTiers: user.channel?.storeEnabled ? user.purchaseTiers : [],
    storePaymentsReady: !stripeEnabled || user.stripeConnectChargesEnabled,
    collections: await Promise.all(
      user.collections.map(async ({ _count, ...c }) => ({
        slug: c.slug,
        name: c.name,
        type: c.type,
        style: c.style,
        description: c.description,
        ...(await resolveCollectionCover(c)),
        colorScheme:
          c.colorSchemeJson || c.paletteJson
            ? resolveColorScheme(c.colorSchemeJson, c.paletteJson)
            : null,
        isFeatured: c.isFeatured,
        itemCount: _count.items,
        url: `/u/${user.username}/c/${c.slug}`,
        rssUrl: `${config.apiUrl}/api/v1/collections/${c.slug}/rss.xml`,
      })),
    ),
    links: {
      channel: user.channel ? resolveChannelUrl(user.channel.slug) : null,
      subscribe: `/u/${user.username}/subscribe`,
      feeds: {
        sound: user.channel ? `${config.apiUrl}/api/v1/u/${user.username}/rss.xml` : null,
      },
      presskit: `${config.apiUrl}/api/v1/u/${user.username}/press-kit.zip`,
    },
    backgroundMusicUrl,
    linkPage: await resolvePublicLinkPage({
      username: user.username,
      socialLinks: user.socialLinks,
      linkPageJson: user.linkPageJson,
      sounds: allSounds.map((s) => ({
        id: s.id,
        title: s.title,
        durationSec: s.durationSec,
        bannerUrl: s.bannerUrl,
        mp3Key: s.mp3Key,
        flacKey: s.flacKey,
      })),
      collections: user.collections.map((c) => ({
        id: c.id,
        slug: c.slug,
        name: c.name,
        coverUrl: c.coverUrl,
        coverKey: c.coverKey,
        isPublic: c.isPublic,
        _count: c._count,
      })),
      playUrlBySoundId,
    }),
  }
}

export default publicProfileRoutes
