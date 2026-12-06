// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { privateLiveBroadcastSelect } from '@tahti/db'
import {
  IdParamSchema,
  ChannelEmbedViewSchema,
  CollectionEmbedViewSchema,
  EmbedTrackPlaySchema,
  OEmbedQuerySchema,
  OEmbedResponseSchema,
  ReleaseEmbedViewSchema,
  ReleaseTrackParamsSchema,
  SlugParamSchema,
  SlugTrackIdParamsSchema,
  soundPlaybackKey,
  openApiResponse,
  parseRouteParams,
} from '@tahti/shared'
import { availableUserWhere } from '../../lib/listed-artist.js'
import { config } from '../../config.js'
import {
  linkReachableCollectionWhere,
  publicCollectionSoundWhere,
  sortCollectionItems,
} from '../collections/helpers.js'
import { presignedGetUrl } from '../../lib/minio.js'
import { resolveReleaseArtworkUrl } from '../../lib/release-artwork.js'
import { resolveCollectionCoverUrl } from '../../lib/collection-cover.js'
import { resolveArtistUrl } from '../../lib/artist-url.js'
import { userName, withSafeName } from '../../lib/safe-names.js'
import { playbackForbiddenBody } from '../../lib/playback-url.js'
import { resolvePlaybackGateStatus } from '../../lib/purchase-tiers.js'

// M14 — oEmbed discovery endpoint + embed metadata
// oEmbed spec: https://oembed.com/
const embedRoutes: FastifyPluginAsync = async (fastify) => {
  // GET /oembed?url=<release-or-channel-url>&format=json
  fastify.get(
    '/oembed',
    {
      schema: {
        tags: ['releases'],
        description: 'M14: oEmbed discovery for channel and smart-link URLs',
        response: openApiResponse(OEmbedResponseSchema, 'OEmbed'),
      },
    },
    async (request, reply) => {
      const parsed = OEmbedQuerySchema.safeParse(request.query)
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message ?? 'Invalid query',
        })
      }
      const { url } = parsed.data

      let embedUrl: string
      let title: string
      let authorName: string
      let authorUrl: string
      let thumbnailUrl: string | undefined

      // Match release smart link: APP_URL/r/<slug>
      const releaseMatch = url.match(/\/r\/([^/?#]+)/)
      if (releaseMatch) {
        const slug = releaseMatch[1]
        const release = await fastify.prisma.release.findFirst({
          where: { smartLinkSlug: slug, state: 'PUBLISHED', user: availableUserWhere },
          select: {
            id: true,
            title: true,
            artworkUrl: true,
            artworkKey: true,
            user: { select: { username: true, displayName: true } },
          },
        })
        if (!release) return reply.status(404).send({ error: 'Release not found' })

        title = release.title
        authorName = userName(release.user)
        authorUrl = resolveArtistUrl(release.user.username)
        embedUrl = `${config.appUrl}/embed/r/${release.id}`
        thumbnailUrl = (await resolveReleaseArtworkUrl(release)) ?? undefined
      } else {
        // Match channel: APP_URL/c/<slug>
        const channelMatch = url.match(/\/c\/([^/?#]+)/)
        if (!channelMatch) return reply.status(404).send({ error: 'Unrecognised URL' })

        const slug = channelMatch[1]
        const channel = await fastify.prisma.channel.findFirst({
          where: { slug, user: availableUserWhere },
          select: { slug: true, user: { select: { username: true, displayName: true } } },
        })
        if (!channel) return reply.status(404).send({ error: 'Channel not found' })

        authorName = userName(channel.user)
        title = `${authorName} — live channel`
        authorUrl = resolveArtistUrl(channel.user.username)
        embedUrl = `${config.appUrl}/embed/c/${slug}`
      }

      return reply.header('Content-Type', 'application/json+oembed').send({
        version: '1.0',
        type: 'rich',
        title,
        author_name: authorName,
        author_url: authorUrl,
        provider_name: 'Tahti',
        provider_url: 'https://tahti.live',
        thumbnail_url: thumbnailUrl,
        thumbnail_width: thumbnailUrl ? 300 : undefined,
        thumbnail_height: thumbnailUrl ? 300 : undefined,
        html: `<iframe src="${embedUrl}" width="400" height="160" frameborder="0" allowtransparency="true" allow="autoplay"></iframe>`,
        width: 400,
        height: 160,
      })
    },
  )

  // GET /api/v1/embed/r/:id — release embed metadata (lightweight, no auth)
  fastify.get(
    '/api/v1/embed/r/:id',
    {
      schema: {
        tags: ['releases'],
        response: openApiResponse(ReleaseEmbedViewSchema, 'ReleaseEmbed'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id } = routeParams

      const release = await fastify.prisma.release.findFirst({
        where: { id, state: 'PUBLISHED', user: availableUserWhere },
        select: {
          id: true,
          title: true,
          type: true,
          artworkUrl: true,
          artworkKey: true,
          smartLinkSlug: true,
          user: { select: { username: true, displayName: true } },
          tracks: {
            orderBy: { position: 'asc' },
            select: {
              id: true,
              position: true,
              title: true,
              durationSec: true,
              streamKey: true,
              peaks: true,
            },
          },
        },
      })

      if (!release) return reply.status(404).send({ error: 'Release not found' })

      const artworkUrl = await resolveReleaseArtworkUrl(release)

      return reply.send({
        id: release.id,
        title: release.title,
        type: release.type,
        artworkUrl,
        smartLinkSlug: release.smartLinkSlug,
        artist: withSafeName(release.user),
        tracks: release.tracks.map((t) => ({
          id: t.id,
          position: t.position,
          title: t.title,
          durationSec: t.durationSec,
          hasStream: !!t.streamKey,
          peaks: (t.peaks as number[] | null) ?? null,
        })),
        embedUrl: `${config.appUrl}/embed/r/${release.id}`,
        profileUrl: resolveArtistUrl(release.user.username),
      })
    },
  )

  // GET /api/v1/embed/c/:slug — channel embed metadata
  fastify.get(
    '/api/v1/embed/c/:slug',
    {
      schema: {
        tags: ['releases'],
        response: openApiResponse(ChannelEmbedViewSchema, 'ChannelEmbed'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { slug } = routeParams

      const channel = await fastify.prisma.channel.findFirst({
        where: { slug, user: availableUserWhere },
        select: {
          slug: true,
          state: true,
          broadcasts: privateLiveBroadcastSelect,
          user: { select: { username: true, displayName: true, avatarUrl: true } },
        },
      })

      if (!channel) return reply.status(404).send({ error: 'Channel not found' })

      const state = channel.broadcasts.length > 0 ? 'OFFLINE' : channel.state
      return reply.send({
        slug: channel.slug,
        state,
        artist: withSafeName(channel.user),
        embedUrl: `${config.appUrl}/embed/c/${slug}`,
        profileUrl: resolveArtistUrl(channel.user.username),
        hlsUrl: state === 'LIVE' ? `${config.hlsBaseUrl}/${slug}/index.m3u8` : null,
      })
    },
  )

  // GET /api/v1/embed/col/:slug — collection/playlist embed metadata (public only)
  fastify.get(
    '/api/v1/embed/col/:slug',
    {
      schema: {
        tags: ['releases'],
        response: openApiResponse(CollectionEmbedViewSchema, 'CollectionEmbed'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { slug } = routeParams

      const collection = await fastify.prisma.collection.findFirst({
        where: { slug, ...linkReachableCollectionWhere },
        select: {
          slug: true,
          name: true,
          coverUrl: true,
          coverKey: true,
          isPublic: true,
          trackSortMode: true,
          user: { select: { username: true, displayName: true } },
          items: {
            where: { sound: publicCollectionSoundWhere },
            orderBy: { position: 'asc' },
            select: {
              position: true,
              sound: {
                select: {
                  id: true,
                  title: true,
                  durationSec: true,
                  createdAt: true,
                  mp3Key: true,
                  flacKey: true,
                  embedProvider: true,
                  embedUri: true,
                  peaks: true,
                },
              },
            },
          },
        },
      })
      if (!collection) return reply.status(404).send({ error: 'Collection not found' })

      return reply.send({
        slug: collection.slug,
        name: collection.name,
        coverUrl: await resolveCollectionCoverUrl(collection),
        embedUrl: `${config.appUrl}/embed/col/${collection.slug}`,
        profileUrl: resolveArtistUrl(collection.user.username),
        artist: withSafeName(collection.user),
        // Only sound-item-backed entries have a single playable file (a release
        // is itself a multi-track grouping) — same limitation as the Manage panel
        // playlist-switch feature (apps/api/src/routes/internal/channel-fallback.ts).
        tracks: sortCollectionItems(
          collection.items.flatMap((item) =>
            item.sound ? [{ position: item.position, sound: item.sound, release: null }] : [],
          ),
          collection.trackSortMode,
        ).map((item) => ({
          id: item.sound.id,
          title: item.sound.title,
          durationSec: item.sound.durationSec,
          hasStream: !!soundPlaybackKey(item.sound),
          embedProvider: item.sound.embedProvider,
          embedUri: item.sound.embedUri,
          peaks: (item.sound.peaks as number[] | null) ?? null,
        })),
      })
    },
  )

  // GET /api/v1/embed/col/:slug/tracks/:trackId/play — short-lived stream URL for embed player
  fastify.get(
    '/api/v1/embed/col/:slug/tracks/:trackId/play',
    {
      schema: {
        tags: ['releases'],
        response: openApiResponse(EmbedTrackPlaySchema, 'EmbedTrackPlay'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(SlugTrackIdParamsSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { slug, trackId } = routeParams

      const collection = await fastify.prisma.collection.findFirst({
        where: { slug, ...linkReachableCollectionWhere },
        select: { id: true },
      })
      if (!collection) return reply.status(404).send({ error: 'Collection not found' })

      const item = await fastify.prisma.collectionItem.findFirst({
        where: {
          collectionId: collection.id,
          soundId: trackId,
          sound: publicCollectionSoundWhere,
        },
        select: {
          sound: {
            select: {
              title: true,
              mp3Key: true,
              flacKey: true,
              status: true,
              peaks: true,
              accessMode: true,
              purchaseTierId: true,
              channel: { select: { userId: true } },
            },
          },
        },
      })
      if (!item?.sound || item.sound.status !== 'READY') {
        return reply.status(404).send({ error: 'Track not found or not ready' })
      }

      const gateStatus = await resolvePlaybackGateStatus(
        fastify.prisma,
        {
          artistUserId: item.sound.channel.userId,
          accessMode: item.sound.accessMode ?? 'FREE',
          purchaseTierId: item.sound.purchaseTierId ?? null,
        },
        request.sessionUser?.id ?? null,
      )
      if (!gateStatus.allowed) {
        return reply.status(403).send(playbackForbiddenBody(gateStatus))
      }

      const key = soundPlaybackKey(item.sound)
      if (!key) return reply.status(409).send({ error: 'Track file not available yet' })

      const url = await presignedGetUrl(key, 300)
      return reply.send({
        url,
        title: item.sound.title,
        expiresInSec: 300,
        peaks: (item.sound.peaks as number[] | null) ?? null,
      })
    },
  )

  // GET /api/v1/embed/r/:id/tracks/:trackId/play — short-lived stream URL for embed player
  fastify.get(
    '/api/v1/embed/r/:id/tracks/:trackId/play',
    {
      schema: {
        tags: ['releases'],
        response: openApiResponse(EmbedTrackPlaySchema, 'EmbedTrackPlay'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(ReleaseTrackParamsSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id, trackId } = routeParams

      const release = await fastify.prisma.release.findFirst({
        where: { id, state: 'PUBLISHED', user: availableUserWhere },
        select: { id: true },
      })
      if (!release) return reply.status(404).send({ error: 'Release not found' })

      const track = await fastify.prisma.releaseTrack.findFirst({
        where: { id: trackId, releaseId: release.id, status: 'READY' },
        select: {
          streamKey: true,
          sourceKey: true,
          title: true,
          peaks: true,
          soundId: true,
        },
      })
      if (!track) return reply.status(404).send({ error: 'Track not found or not ready' })

      if (track.soundId) {
        const linked = await fastify.prisma.sound.findUnique({
          where: { id: track.soundId },
          select: {
            accessMode: true,
            purchaseTierId: true,
            channel: { select: { userId: true } },
          },
        })
        if (linked) {
          const gateStatus = await resolvePlaybackGateStatus(
            fastify.prisma,
            {
              artistUserId: linked.channel.userId,
              accessMode: linked.accessMode ?? 'FREE',
              purchaseTierId: linked.purchaseTierId ?? null,
            },
            request.sessionUser?.id ?? null,
          )
          if (!gateStatus.allowed) {
            return reply.status(403).send(playbackForbiddenBody(gateStatus))
          }
        }
      }

      const key = track.streamKey ?? track.sourceKey
      if (!key) return reply.status(409).send({ error: 'Track file not available yet' })

      const url = await presignedGetUrl(key, 300)
      return reply.send({
        url,
        title: track.title,
        expiresInSec: 300,
        peaks: (track.peaks as number[] | null) ?? null,
      })
    },
  )
}

export default embedRoutes
