// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import type { Prisma } from '@tahti/db'
import {
  ChannelSoundsResponseSchema,
  SlugParamSchema,
  soundPlaybackKey,
  openApiResponse,
  parseColorScheme,
  parseRouteParams,
} from '@tahti/shared'
import { listedArtistSoundWhere } from '../../lib/listed-artist.js'
import { serializeSound } from '../../lib/sound-metadata.js'
import { getCachedJson } from '../../lib/json-cache.js'
import { loadSoundEngagementCounts } from '../../lib/sound-engagement-counts.js'
import { resolveGatedPlaybackUrl } from '../../lib/playback-url.js'

const CHANNEL_ITEMS_PER_KIND = 50

const channelItemSelect = {
  id: true,
  title: true,
  artistName: true,
  credits: true,
  description: true,
  durationSec: true,
  fileSizeBytes: true,
  mp3Key: true,
  flacKey: true,
  createdAt: true,
  releasedAt: true,
  genre: true,
  genreCustom: true,
  subGenres: true,
  contentType: true,
  mixVersion: true,
  bpm: true,
  musicalKey: true,
  bpmDetected: true,
  keyDetected: true,
  useDetectedBpmKey: true,
  bannerUrl: true,
  license: true,
  commentary: true,
  tracklist: true,
  peaks: true,
  repostToDownload: true,
  followToDownload: true,
  downloadsEnabled: true,
  backgroundUrl: true,
  slideshowUrls: true,
  galleryMode: true,
  galleryAudioReactive: true,
  visualPreset: true,
  colorSchemeJson: true,
  embedProvider: true,
  embedUri: true,
  accessMode: true,
  purchaseTierId: true,
} satisfies Prisma.SoundSelect

const channelItemsRoute: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/channels/:slug/items',
    {
      schema: {
        tags: ['channel'],
        description: 'Public sound items for channel page',
        response: openApiResponse(ChannelSoundsResponseSchema, 'ChannelSounds'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { slug } = routeParams

      const channel = await fastify.prisma.channel.findUnique({
        where: { slug },
        select: { id: true, userId: true },
      })

      if (!channel) {
        return reply.status(404).send({ error: 'Channel not found' })
      }

      // Cache metadata only — never presigned URLs. Gated tracks must not leak a
      // URL via Redis or getCachedJson's in-flight promise, and entitlement is
      // per viewer.
      const cached = await getCachedJson(`channel:items:${slug}`, 15, async () => {
        // Hosted tracks and embeds are read separately so a channel with
        // hundreds of imported embeds (DJ sets from hearthis.at) still lists
        // its own uploads instead of only the newest 50 embeds.
        const where = {
          channelId: channel.id,
          status: 'READY' as const,
          isPublic: true,
          ...listedArtistSoundWhere,
        }
        const [hosted, embeds] = await Promise.all([
          fastify.prisma.sound.findMany({
            where: { ...where, embedProvider: null },
            orderBy: { createdAt: 'desc' },
            take: CHANNEL_ITEMS_PER_KIND,
            select: channelItemSelect,
          }),
          fastify.prisma.sound.findMany({
            where: { ...where, NOT: { embedProvider: null } },
            orderBy: { createdAt: 'desc' },
            take: CHANNEL_ITEMS_PER_KIND,
            select: channelItemSelect,
          }),
        ])
        const items = [...hosted, ...embeds].sort(
          (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
        )

        const countsFor = await loadSoundEngagementCounts(
          fastify.prisma,
          items.map((item) => item.id),
        )

        return items.map((item) => {
          const { colorSchemeJson, ...rest } = item
          const accentColor = parseColorScheme(colorSchemeJson)?.accent ?? null
          const counts = countsFor(item.id)
          return {
            ...serializeSound(rest),
            fileSizeBytes: Number(item.fileSizeBytes),
            commentCount: counts.commentCount,
            likeCount: counts.likeCount,
            playCount: counts.playCount,
            downloadCount: counts.downloadCount,
            accentColor,
          }
        })
      })

      const viewerUserId = request.sessionUser?.id ?? null
      const itemsWithUrls = await Promise.all(
        cached.map(async (item) => {
          const { url, gate } = await resolveGatedPlaybackUrl(fastify.prisma, {
            playbackKey: soundPlaybackKey(item),
            artistUserId: channel.userId,
            accessMode: item.accessMode,
            purchaseTierId: item.purchaseTierId,
            viewerUserId,
          })
          return { ...item, audioUrl: url, gate }
        }),
      )

      return reply.send(itemsWithUrls)
    },
  )
}

export default channelItemsRoute
