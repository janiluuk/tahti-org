// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyInstance, FastifyPluginAsync } from 'fastify'
import {
  PublicChannelViewSchema,
  SlugParamSchema,
  openApiResponse,
  parseRouteParams,
} from '@tahti/shared'
import { config } from '../../config.js'
import { fetchMountSignalStatus } from '../../lib/icecast-status.js'
import { signPrivateHlsUrl } from '../../lib/private-hls-signed-url.js'
import { liveHlsUrl } from '../../lib/stream-quality.js'
import { resolveColorScheme, TAHTI_RADIO_SLUG } from '@tahti/shared'
import { getCachedJson } from '../../lib/json-cache.js'
import { trackArtistName } from '../../lib/safe-names.js'
import { findNowPlayingRotationIndex } from '../../lib/rotation-now-playing.js'
import { privateLiveBroadcastSelect } from '@tahti/db'
import { showOnAirFor } from '../../lib/radio-show-on-air.js'

const channelGetRoute: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/channels/:slug',
    {
      schema: {
        tags: ['channel'],
        description: 'Public channel page payload (LISTENER-002 schedule + HLS when live)',
        response: openApiResponse(PublicChannelViewSchema, 'PublicChannel'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { slug } = routeParams

      // Several listener-facing components each poll this endpoint
      // independently on their own timer (mini-player, live-player-section,
      // sticky-live-bar, radio-player-section, dashboard channel-controls) —
      // a short cache collapses all of a popular channel's concurrent
      // pollers into one DB round trip instead of one per client. TTL stays
      // well under the ~20s orchestrator now-playing sync cadence so this
      // never makes the payload noticeably staler than it already is.
      const result = await getCachedJson(`channel:${slug}`, 5, () =>
        computeChannelView(fastify, slug),
      )
      if (!result) return reply.status(404).send({ error: 'Channel not found' })
      const { ownerId, privateLive, ...view } = result
      if (privateLive && request.sessionUser?.id !== ownerId) {
        return reply.send(hidePrivateLive(view))
      }
      if (
        privateLive &&
        view.hlsUrl &&
        config.privateHlsSigningSecret &&
        request.sessionUser?.id === ownerId
      ) {
        return reply.send({
          ...view,
          hlsUrl: signPrivateHlsUrl(view.hlsUrl, config.privateHlsSigningSecret),
        })
      }
      return reply.send(view)
    },
  )
}

type ChannelView = Omit<
  NonNullable<Awaited<ReturnType<typeof computeChannelView>>>,
  'ownerId' | 'privateLive'
>

/** A PRIVATE session is only for its artist: everyone else sees the channel as off air. */
function hidePrivateLive(view: ChannelView): ChannelView {
  return {
    ...view,
    state: 'OFFLINE',
    hlsUrl: null,
    signalConnected: false,
    nowPlaying: null,
    nowPlayingNext: null,
    nowPlayingShow: null,
    nowPlayingTitle: null,
    nowPlayingSoundId: null,
    nowPlayingArtistName: null,
    nowPlayingArtistUsername: null,
    nowPlayingArtworkUrl: null,
    nowPlayingDurationSec: null,
    nowPlayingUpdatedAt: null,
  }
}

async function computeChannelView(fastify: FastifyInstance, slug: string) {
  // A suspended artist's channel is down, like their profile.
  const channel = await fastify.prisma.channel.findFirst({
    where: { slug, user: { suspendedAt: null } },
    select: {
      id: true,
      userId: true,
      slug: true,
      state: true,
      broadcasts: privateLiveBroadcastSelect,
      channelKind: true,
      liveSourceMount: true,
      nextBroadcastAt: true,
      nextBroadcastNote: true,
      galleryMode: true,
      slideshowImages: true,
      textLayerMode: true,
      textLayerText: true,
      textLayerAlign: true,
      videoBackgroundUrl: true,
      headerStyle: true,
      brandAccentPreset: true,
      colorSchemeJson: true,
      visualPreset: true,
      visualSettingsJson: true,
      slideshowPreset: true,
      slideshowIntervalSeconds: true,
      slideshowTransitionMs: true,
      slideshowAutoplay: true,
      autoplayEnabled: true,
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
      pageLayoutJson: true,
      artistBlockVisibilityJson: true,
      topBarText: true,
      showSiteSidebar: true,
      showSiteBottomBar: true,
      showSiteHeader: true,
      nowPlayingTitle: true,
      nowPlayingSoundId: true,
      nowPlayingArtistName: true,
      nowPlayingArtistUsername: true,
      nowPlayingArtworkUrl: true,
      nowPlayingDurationSec: true,
      nowPlayingUpdatedAt: true,
      user: {
        select: {
          username: true,
          displayName: true,
          bio: true,
          avatarUrl: true,
          avatarPosterUrl: true,
          countryCode: true,
          pronouns: true,
          socialLinks: true,
          tier: true,
          showJoinDate: true,
          isMember: true,
          chatEnabled: true,
          showShareButton: true,
          showPageHero: true,
          createdAt: true,
        },
      },
    },
  })

  if (!channel) return null

  const hlsUrl =
    channel.state === 'LIVE' ? liveHlsUrl(config.hlsBaseUrl, channel.slug, channel.user.tier) : null

  // Real ingest signal, not just channel.state -- the 24/7 fallback rotation
  // also sets state to LIVE (see channel-fallback-reconciler.ts), so state
  // alone can't tell a listener whether a human is actually broadcasting.
  const signalConnected =
    channel.state === 'LIVE'
      ? (await fetchMountSignalStatus(config.icecastBaseUrl, channel.liveSourceMount)).connected
      : false

  const { showJoinDate, createdAt, ...userRest } = channel.user
  // Internal Icecast mount path -- never leak it in the public payload.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { liveSourceMount, userId, broadcasts, ...channelRest } = channel

  // Stale poller data (orchestrator down, channel not actually running) is
  // worse than none — a "now playing" that hasn't moved in minutes reads as
  // broken, not just outdated.
  const NOW_PLAYING_STALE_MS = 2 * 60 * 1000
  const nowPlayingFresh =
    channel.nowPlayingUpdatedAt != null &&
    Date.now() - channel.nowPlayingUpdatedAt.getTime() < NOW_PLAYING_STALE_MS
  const nowPlaying =
    nowPlayingFresh && channel.nowPlayingTitle && channel.nowPlayingArtistName
      ? {
          soundId: channel.nowPlayingSoundId,
          title: channel.nowPlayingTitle,
          artistName: channel.nowPlayingArtistName,
          artistUsername: channel.nowPlayingArtistUsername,
          artworkUrl: channel.nowPlayingArtworkUrl,
          durationSec: channel.nowPlayingDurationSec,
          startedAt: channel.nowPlayingUpdatedAt!.toISOString(),
        }
      : null

  const nowPlayingShow =
    nowPlaying && channel.slug === TAHTI_RADIO_SLUG
      ? await showOnAirFor(fastify.prisma, channel.id, nowPlaying.soundId)
      : null

  // Curated-rotation channels (Tahti Selects) play a fixed, ordered playlist —
  // find the currently-playing entry and report the one after it.
  let nowPlayingNext: {
    title: string
    artistName: string
    artistUsername: string | null
  } | null = null
  if (nowPlaying) {
    const curated = await fastify.prisma.curatedRotationItem.findMany({
      where: { channelId: channel.id, sound: { isPublic: true, status: 'READY' } },
      orderBy: { position: 'asc' },
      select: {
        sound: {
          select: {
            id: true,
            title: true,
            artistName: true,
            channel: {
              select: { user: { select: { displayName: true, username: true } } },
            },
          },
        },
      },
    })
    if (curated.length > 1) {
      const idx = findNowPlayingRotationIndex(curated, nowPlaying)
      if (idx !== -1) {
        const next = curated[(idx + 1) % curated.length]!.sound
        nowPlayingNext = {
          title: next.title,
          artistName: trackArtistName(next),
          artistUsername: next.artistName ? null : next.channel.user.username,
        }
      }
    }
  }

  // Deduplicated plays across the channel's public tracks — the same
  // measure as each track row's play count.
  const publicPlays = await fastify.prisma.listenEvent.count({
    where: { sound: { channelId: channel.id, isPublic: true, status: 'READY' } },
  })

  return {
    ...channelRest,
    ownerId: userId,
    privateLive: broadcasts.length > 0,
    publicPlays,
    user: {
      ...userRest,
      joinDate: showJoinDate ? createdAt.toISOString() : null,
    },
    nextBroadcastAt:
      channel.nextBroadcastAt && channel.nextBroadcastAt.getTime() > Date.now()
        ? channel.nextBroadcastAt.toISOString()
        : null,
    hlsUrl,
    signalConnected,
    colorScheme: resolveColorScheme(channel.colorSchemeJson, null),
    nowPlaying,
    nowPlayingNext,
    nowPlayingShow,
  }
}

export default channelGetRoute
