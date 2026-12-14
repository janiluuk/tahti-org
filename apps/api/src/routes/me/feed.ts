// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import type { FeedItem } from '@tahti/shared'
import { MyFeedResponseSchema, soundPlaybackKey, openApiResponse } from '@tahti/shared'
import { requireAuth } from '../../plugins/auth.js'
import { resolveChannelUrl } from '../../lib/channel-url.js'
import { availableUserWhere } from '../../lib/listed-artist.js'
import { resolveReleaseArtwork } from '../../lib/release-artwork.js'
import { resolveGatedPlaybackUrl } from '../../lib/playback-url.js'
import { repostFeedItems } from '../../lib/feed-reposts.js'

const FEED_LIMIT = 40

// GET /api/me/feed — recent posts, public tracks, and (for Tahti Radio–opted-in
// artists) published releases from artists the current user follows.
const meFeedRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/me/feed',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['channel'],
        description: 'M40: activity feed from followed artists',
        response: openApiResponse(MyFeedResponseSchema, 'MyFeed'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!

      // Followed artists who are suspended or deleted drop out of the feed,
      // as they do from search, Discover and the charts.
      const follows = await fastify.prisma.artistFollow.findMany({
        where: { followerUserId: user.id, artist: availableUserWhere },
        select: { artistUserId: true },
      })
      const artistIds = follows.map((f) => f.artistUserId)

      if (artistIds.length === 0) {
        return reply.send({ items: [], followingCount: 0 })
      }

      const [posts, tracks, releases, reposts] = await Promise.all([
        fastify.prisma.artistPost.findMany({
          where: { userId: { in: artistIds }, publishAt: { lte: new Date() } },
          orderBy: { publishAt: 'desc' },
          take: FEED_LIMIT,
          include: { user: { select: { username: true, displayName: true, avatarUrl: true } } },
        }),
        fastify.prisma.sound.findMany({
          where: { channel: { userId: { in: artistIds } }, isPublic: true, status: 'READY' },
          orderBy: { createdAt: 'desc' },
          take: FEED_LIMIT,
          select: {
            id: true,
            title: true,
            bannerUrl: true,
            peaks: true,
            mp3Key: true,
            flacKey: true,
            createdAt: true,
            accessMode: true,
            purchaseTierId: true,
            channel: {
              select: {
                slug: true,
                userId: true,
                user: { select: { username: true, displayName: true, avatarUrl: true } },
              },
            },
          },
        }),
        // Releases only surface when the artist is opted into Tahti Radio
        // (`metaStreamOptOut = false` — included by default).
        fastify.prisma.release.findMany({
          where: {
            userId: { in: artistIds },
            state: 'PUBLISHED',
            publishedAt: { not: null },
            user: { channel: { metaStreamOptOut: false } },
          },
          orderBy: { publishedAt: 'desc' },
          take: FEED_LIMIT,
          select: {
            id: true,
            title: true,
            type: true,
            artworkUrl: true,
            artworkKey: true,
            publishedAt: true,
            smartLinkSlug: true,
            user: { select: { username: true, displayName: true, avatarUrl: true } },
          },
        }),
        repostFeedItems(fastify.prisma, {
          reposterIds: artistIds,
          viewerUserId: user.id,
          limit: FEED_LIMIT,
        }),
      ])

      const trackIds = tracks.map((t) => t.id)
      const myLikes = trackIds.length
        ? await fastify.prisma.soundLike.findMany({
            where: { userId: user.id, soundId: { in: trackIds } },
            select: { soundId: true },
          })
        : []
      const likedIds = new Set(myLikes.map((l) => l.soundId))
      const likeCounts = trackIds.length
        ? await fastify.prisma.soundLike.groupBy({
            by: ['soundId'],
            where: { soundId: { in: trackIds } },
            _count: true,
          })
        : []
      const likeCountById = new Map(likeCounts.map((l) => [l.soundId, l._count]))
      const playbackByTrackId = new Map<
        string,
        {
          audioUrl: string | null
          gate: { reason: 'SUBSCRIBERS_ONLY' | 'PURCHASE'; tierId?: string } | null
        }
      >()
      await Promise.all(
        tracks.map(async (track) => {
          const { url, gate } = await resolveGatedPlaybackUrl(fastify.prisma, {
            playbackKey: soundPlaybackKey(track),
            artistUserId: track.channel.userId,
            accessMode: track.accessMode,
            purchaseTierId: track.purchaseTierId,
            viewerUserId: user.id,
          })
          playbackByTrackId.set(track.id, { audioUrl: url, gate })
        }),
      )

      const releaseItems: FeedItem[] = await Promise.all(
        releases.map(async (r): Promise<FeedItem> => ({
          kind: 'release',
          id: r.id,
          date: (r.publishedAt ?? new Date()).toISOString(),
          artist: r.user,
          title: r.title,
          releaseType: r.type,
          ...(await resolveReleaseArtwork(r)),
          url: `/r/${r.smartLinkSlug}`,
        })),
      )

      const items: FeedItem[] = [
        ...posts.map((p): FeedItem => ({
          kind: 'post',
          id: p.id,
          date: p.publishAt.toISOString(),
          artist: p.user,
          title: p.title,
          body: p.body,
          images: p.images,
          linkUrl: p.linkUrl,
          linkLabel: p.linkLabel,
          category: p.category,
          url: `/u/${p.user.username}`,
        })),
        ...tracks.map((t): FeedItem => {
          const playback = playbackByTrackId.get(t.id)
          return {
            kind: 'track',
            id: t.id,
            date: t.createdAt.toISOString(),
            artist: t.channel.user,
            title: t.title,
            bannerUrl: t.bannerUrl,
            audioUrl: playback?.audioUrl ?? null,
            peaks: Array.isArray(t.peaks) ? (t.peaks as number[]) : null,
            gate: playback?.gate ?? null,
            channelSlug: t.channel.slug,
            liked: likedIds.has(t.id),
            likeCount: likeCountById.get(t.id) ?? 0,
            url: resolveChannelUrl(t.channel.slug, { hash: `sound-item-${t.id}` }),
          }
        }),
        ...releaseItems,
        ...reposts,
      ]
        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
        .slice(0, FEED_LIMIT)

      return reply.send({ items, followingCount: artistIds.length })
    },
  )
}

export default meFeedRoutes
