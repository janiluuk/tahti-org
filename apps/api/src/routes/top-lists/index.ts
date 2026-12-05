// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import {
  LovedListResponseSchema,
  TopListPeriodSchema,
  TopListResponseSchema,
  TopListSortSchema,
  openApiResponse,
} from '@tahti/shared'
import { buildTopList, periodSince } from '../../lib/top-lists.js'
import { buildLovedList } from '../../lib/loved-list.js'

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

const topListsRoutes: FastifyPluginAsync = async (fastify) => {
  // GET /api/top-lists?period=week|month&contentTypes=DJ_SET,RADIO_SHOW&sort=asc&genre=Techno
  fastify.get(
    '/api/top-lists',
    { schema: { response: openApiResponse(TopListResponseSchema, 'TopList') } },
    async (request, reply) => {
      const query = request.query as Record<string, unknown>
      const period = TopListPeriodSchema.safeParse(query.period)
      if (!period.success) return reply.status(400).send({ error: 'Invalid period' })

      const sort = TopListSortSchema.safeParse(query.sort ?? 'desc')
      if (!sort.success) return reply.status(400).send({ error: 'Invalid sort' })

      let contentTypes: string[] | undefined
      if (typeof query.contentTypes === 'string' && query.contentTypes.length > 0) {
        contentTypes = query.contentTypes.split(',').filter((t) => VALID_CONTENT_TYPES.includes(t))
        if (contentTypes.length === 0) {
          return reply.status(400).send({ error: 'Invalid contentTypes' })
        }
      }

      const genre =
        typeof query.genre === 'string' && query.genre.length > 0 ? query.genre : undefined

      const entries = await buildTopList(fastify.prisma, {
        since: periodSince(period.data),
        contentTypes,
        genre,
        sort: sort.data,
        limit: 20,
      })

      return reply.send({ period: period.data, entries })
    },
  )

  // GET /api/top-lists/loved?contentTypes=DJ_SET&genre=Techno — most-loved
  // public tracks, counting each listener's LOVE once.
  fastify.get(
    '/api/top-lists/loved',
    { schema: { response: openApiResponse(LovedListResponseSchema, 'LovedList') } },
    async (request, reply) => {
      const query = request.query as Record<string, unknown>
      let contentTypes: string[] | undefined
      if (typeof query.contentTypes === 'string' && query.contentTypes.length > 0) {
        contentTypes = query.contentTypes.split(',').filter((t) => VALID_CONTENT_TYPES.includes(t))
        if (contentTypes.length === 0) {
          return reply.status(400).send({ error: 'Invalid contentTypes' })
        }
      }
      const genre =
        typeof query.genre === 'string' && query.genre.length > 0 ? query.genre : undefined

      const entries = await buildLovedList(fastify.prisma, { contentTypes, genre, limit: 20 })
      return reply.send({ entries })
    },
  )
}

export default topListsRoutes
