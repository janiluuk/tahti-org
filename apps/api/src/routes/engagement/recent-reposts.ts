// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import {
  RecentRepostsQuerySchema,
  RecentRepostsResponseSchema,
  openApiResponse,
} from '@tahti/shared'
import { repostFeedItems } from '../../lib/feed-reposts.js'

const recentRepostsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/v1/reposts/recent',
    {
      schema: {
        tags: ['engagement'],
        description: 'Public: tracks and sets people reposted lately, one entry per track',
        response: openApiResponse(RecentRepostsResponseSchema, 'RecentReposts'),
      },
    },
    async (request, reply) => {
      const query = RecentRepostsQuerySchema.safeParse(request.query)
      if (!query.success) return reply.status(400).send({ error: 'Invalid query' })
      const items = await repostFeedItems(fastify.prisma, {
        reposterIds: null,
        viewerUserId: request.sessionUser?.id ?? null,
        limit: query.data.limit,
      })
      return reply.send({ items })
    },
  )
}

export default recentRepostsRoutes
