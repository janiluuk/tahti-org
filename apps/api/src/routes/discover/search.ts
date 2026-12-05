// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import type { PrismaClient } from '@tahti/db'
import {
  SearchQuerySchema,
  SearchResponseSchema,
  type SearchResponse,
  openApiResponse,
} from '@tahti/shared'
import { resolveCollectionCover } from '../../lib/collection-cover.js'
import { trackArtistName, userName } from '../../lib/safe-names.js'
import { resolveGatedPlaybackUrl } from '../../lib/playback-url.js'
import { soundPlaybackKey } from '@tahti/shared'

/** Tags are stored as written (trimmed, case kept), and Prisma's array `has`
 * is case-sensitive, so the case-insensitive match needs raw SQL. The
 * `"channel"."lower_tags"("tags")` expression must stay exactly as written:
 * it is what the `Sound_lower_tags_idx` GIN index is built on. */
async function publicSoundIdsWithTag(prisma: PrismaClient, tag: string): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "channel"."Sound"
    WHERE "isPublic" = true
      AND "status" = 'READY'
      AND "channel"."lower_tags"("tags") @> ARRAY[lower(${tag})]
  `
  return rows.map((r) => r.id)
}

/** Core search, shared by the public REST route and the MCP `search` tool —
 * kept as one function so the two surfaces can't drift out of sync. */
export async function performSearch(
  prisma: PrismaClient,
  {
    q,
    tag,
    type,
    count,
  }: {
    q?: string
    tag?: string
    type: 'all' | 'tracks' | 'artists' | 'collections'
    count: number
  },
  viewerUserId: string | null = null,
): Promise<SearchResponse> {
  const searchTracks = (q || tag) && type !== 'artists' && type !== 'collections'
  const tagIds = searchTracks && tag ? await publicSoundIdsWithTag(prisma, tag) : null
  const [tracks, artists, collections] = await Promise.all([
    !searchTracks
      ? []
      : prisma.sound.findMany({
          where: {
            ...(q ? { title: { contains: q, mode: 'insensitive' as const } } : {}),
            ...(tagIds ? { id: { in: tagIds } } : {}),
            isPublic: true,
            status: 'READY',
            channel: { user: { deletedAt: null, suspendedAt: null } },
          },
          take: count,
          orderBy: { releasedAt: 'desc' },
          select: {
            id: true,
            title: true,
            artistName: true,
            durationSec: true,
            bannerUrl: true,
            mp3Key: true,
            flacKey: true,
            accessMode: true,
            purchaseTierId: true,
            embedProvider: true,
            embedUri: true,
            peaks: true,
            channel: {
              select: {
                slug: true,
                userId: true,
                user: { select: { username: true, displayName: true } },
              },
            },
          },
        }),
    !q || type === 'tracks'
      ? []
      : prisma.user.findMany({
          where: {
            OR: [
              { displayName: { contains: q, mode: 'insensitive' } },
              { username: { contains: q, mode: 'insensitive' } },
            ],
            deletedAt: null,
            suspendedAt: null,
          },
          take: count,
          orderBy: { displayName: 'asc' },
          select: {
            username: true,
            displayName: true,
            avatarUrl: true,
            channel: { select: { slug: true } },
          },
        }),
    !q || type === 'tracks' || type === 'artists'
      ? []
      : prisma.collection.findMany({
          where: {
            name: { contains: q, mode: 'insensitive' },
            isPublic: true,
            user: { deletedAt: null, suspendedAt: null },
          },
          take: count,
          orderBy: { name: 'asc' },
          select: {
            slug: true,
            name: true,
            coverUrl: true,
            coverKey: true,
            isPublic: true,
            user: { select: { username: true, displayName: true } },
          },
        }),
  ])

  const collectionsWithCovers = await Promise.all(
    collections.map(async (c) => ({
      slug: c.slug,
      name: c.name,
      ...(await resolveCollectionCover(c)),
      ownerUsername: c.user.username,
      ownerDisplayName: userName(c.user),
    })),
  )

  return {
    tracks: await Promise.all(
      tracks.map(async (t) => {
        const { url, gate } = await resolveGatedPlaybackUrl(prisma, {
          playbackKey: soundPlaybackKey(t),
          artistUserId: t.channel.userId,
          accessMode: t.accessMode,
          purchaseTierId: t.purchaseTierId,
          viewerUserId,
        })
        return {
          id: t.id,
          title: t.title,
          artistName: trackArtistName(t),
          artistUsername: t.artistName ? null : t.channel.user.username,
          channelSlug: t.channel.slug,
          durationSec: t.durationSec,
          coverUrl: t.bannerUrl,
          audioUrl: url,
          gate,
          embedProvider: t.embedProvider,
          embedUri: t.embedUri,
          peaks: Array.isArray(t.peaks) ? (t.peaks as number[]) : null,
        }
      }),
    ),
    artists: artists.map((a) => ({
      username: a.username,
      displayName: userName(a),
      avatarUrl: a.avatarUrl,
      channelSlug: a.channel?.slug ?? null,
    })),
    collections: collectionsWithCovers,
  }
}

const searchRoute: FastifyPluginAsync = async (fastify) => {
  // GET /api/v1/search?q=...&tag=...&type=all|tracks|artists&count=20 — public, no auth required.
  fastify.get(
    '/api/v1/search',
    {
      schema: {
        tags: ['discover'],
        description:
          'Full-text search across public tracks and artists; `tag` filters tracks by exact tag',
        response: openApiResponse(SearchResponseSchema, 'SearchResponse'),
      },
    },
    async (request, reply) => {
      const parsed = SearchQuerySchema.safeParse(request.query)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid query' })
      }
      if (!parsed.data.q && !parsed.data.tag) {
        return reply.status(400).send({ error: 'q or tag is required' })
      }
      const result = await performSearch(
        fastify.prisma,
        parsed.data,
        request.sessionUser?.id ?? null,
      )
      return reply.send(result)
    },
  )
}

export default searchRoute
