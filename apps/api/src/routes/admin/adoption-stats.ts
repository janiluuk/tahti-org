// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { AdminAdoptionStatsSchema, openApiResponse } from '@tahti/shared'
import { requireBoard } from '../../plugins/auth.js'
import { collectAdoptionStats } from '../../lib/adoption-stats.js'

const adminAdoptionStatsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/admin/stats/adoption',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        description:
          'Registrations, uploaded tracks, activation funnel and verification rate for the admin dashboard',
        response: openApiResponse(AdminAdoptionStatsSchema, 'AdminAdoptionStats'),
      },
    },
    async (request, reply) => {
      const raw = (request.query as { days?: string | number } | undefined)?.days
      const parsed = typeof raw === 'string' ? Number.parseInt(raw, 10) : (raw ?? 30)
      const days = Number.isFinite(parsed) ? Math.min(Math.max(Number(parsed), 7), 90) : 30
      return reply.send(await collectAdoptionStats(fastify.prisma, { days }))
    },
  )
}

export default adminAdoptionStatsRoutes
