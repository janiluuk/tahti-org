// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { LatestTracksResponseSchema, openApiResponse } from '@tahti/shared'
import { getCachedJson } from '../../lib/json-cache.js'
import { toGatedGalleryItem } from '../../lib/playback-url.js'
import { listedArtistSoundWhere } from '../../lib/listed-artist.js'
import { loadSoundEngagementCounts } from '../../lib/sound-engagement-counts.js'

const CACHE_TTL_SEC = 30
const DEFAULT_LIMIT = 24
const MAX_LIMIT = 50
const VALID_CONTENT_TYPES = [
  'LIVE',
  'TRACK',
  'DJ_SET',
  'PODCAST',
  'REMIX',
  'SHOW',
  'EPISODE',
  'CLIP',
  'EMBED',
]

// GET /api/discover/latest-tracks?limit=24&genre=Techno&contentTypes=DJ_SET
// — public, no auth required. Newest public sound items, for the Discover
// "Latest tracks" widget — chronological, not ranked by listens (that's
// /api/top-lists).
const latestTracksRoute: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/discover/latest-tracks',
    {
      schema: {
        tags: ['discover'],
        description: 'Newest public tracks, for the Discover "Latest tracks" widget',
        response: openApiResponse(LatestTracksResponseSchema, 'LatestTracks'),
      },
    },
    async (request, reply) => {
      const query = request.query as Record<string, unknown>
      const limit = Math.min(
        MAX_LIMIT,
        Math.max(1, Number.parseInt(String(query.limit ?? DEFAULT_LIMIT), 10) || DEFAULT_LIMIT),
      )
      const genre =
        typeof query.genre === 'string' && query.genre.length > 0 ? query.genre : undefined

      let contentTypes: string[] | undefined
      if (typeof query.contentTypes === 'string' && query.contentTypes.length > 0) {
        contentTypes = query.contentTypes.split(',').filter((t) => VALID_CONTENT_TYPES.includes(t))
        if (contentTypes.length === 0) {
          return reply.status(400).send({ error: 'Invalid contentTypes' })
        }
      }

      // Only the catalog query is shared between viewers: playback gating
      // below still runs per request.
      const cacheKey = `latest-tracks:${limit}:${genre ?? ''}:${(contentTypes ?? []).slice().sort().join(',')}`
      const cached = await getCachedJson(cacheKey, CACHE_TTL_SEC, async () => {
        const found = await fastify.prisma.sound.findMany({
          where: {
            isPublic: true,
            status: 'READY',
            ...listedArtistSoundWhere,
            ...(genre ? { genre } : {}),
            ...(contentTypes ? { contentType: { in: contentTypes as never[] } } : {}),
            OR: [{ mp3Key: { not: null } }, { flacKey: { not: null } }],
          },
          orderBy: { releasedAt: 'desc' },
          take: limit,
          select: {
            id: true,
            title: true,
            artistName: true,
            bannerUrl: true,
            durationSec: true,
            mp3Key: true,
            flacKey: true,
            accessMode: true,
            purchaseTierId: true,
            genre: true,
            genreCustom: true,
            peaks: true,
            createdAt: true,
            downloadsEnabled: true,
            channel: {
              select: {
                slug: true,
                userId: true,
                user: { select: { username: true, displayName: true, avatarUrl: true } },
              },
            },
          },
        })
        const countsFor = await loadSoundEngagementCounts(
          fastify.prisma,
          found.map((row) => row.id),
        )
        return found.map((row) => ({
          ...row,
          createdAt: row.createdAt.toISOString(),
          counts: countsFor(row.id),
        }))
      })

      const viewerUserId = request.sessionUser?.id ?? null
      const items = await Promise.all(
        cached.map(async ({ counts, ...item }) => ({
          ...(await toGatedGalleryItem(fastify.prisma, item, viewerUserId)),
          artistAvatarUrl: item.artistName ? null : item.channel.user.avatarUrl,
          genre: item.genreCustom ?? item.genre,
          createdAt: item.createdAt,
          downloadsEnabled: item.downloadsEnabled,
          ...counts,
        })),
      )

      return reply.send({ items })
    },
  )
}

export default latestTracksRoute
