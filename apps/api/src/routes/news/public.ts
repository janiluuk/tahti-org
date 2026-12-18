// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { NewsFeedResponseSchema, openApiResponse } from '@tahti/shared'

const NEWS_FEED_LIMIT = 10

/** Homepage news feed — published posts only, most recent first. */
const newsPublicRoute: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/v1/news',
    {
      schema: {
        tags: ['channel'],
        description: 'Public homepage news feed — published posts, most recent first',
        response: openApiResponse(NewsFeedResponseSchema, 'NewsFeed'),
      },
    },
    async (request, reply) => {
      const query = request.query as { platformOnly?: string }
      const platformOnly = query.platformOnly === 'true' || query.platformOnly === '1'
      const posts = await fastify.prisma.newsPost.findMany({
        where: {
          publishedAt: { not: null },
          ...(platformOnly ? { sourceKey: null } : {}),
        },
        orderBy: { publishedAt: 'desc' },
        take: NEWS_FEED_LIMIT,
        select: {
          id: true,
          headline: true,
          summary: true,
          imageUrl: true,
          linkUrl: true,
          linkLabel: true,
          authorName: true,
          sourceKey: true,
          publishedAt: true,
        },
      })

      return reply.send(
        posts.map((p) => ({
          id: p.id,
          headline: p.headline,
          summary: p.summary,
          imageUrl: p.imageUrl,
          linkUrl: p.linkUrl,
          linkLabel: p.linkLabel,
          authorName: p.authorName,
          sourceKey: p.sourceKey,
          publishedAt: p.publishedAt!.toISOString(),
        })),
      )
    },
  )
}

export default newsPublicRoute
