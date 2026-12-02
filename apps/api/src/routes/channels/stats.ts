// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { getCachedJson } from '../../lib/json-cache.js'

const STATS_CACHE_TTL_SEC = 300

const channelStatsRoute: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/v1/stats',
    {
      schema: {
        tags: ['channel'],
        description:
          'Public platform stats — active artists, broadcasts this month, total hours, storage',
        response: {
          200: {
            type: 'object',
            properties: {
              activeArtists: { type: 'integer' },
              broadcastsThisMonth: { type: 'integer' },
              totalHours: { type: 'number' },
              totalStorageBytes: { type: 'integer' },
            },
            required: ['activeArtists', 'broadcastsThisMonth', 'totalHours', 'totalStorageBytes'],
          },
        },
      },
    },
    async (_request, reply) =>
      reply.send(await getCachedJson('v1-stats', STATS_CACHE_TTL_SEC, loadStats)),
  )

  async function loadStats() {
    const now = new Date()
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1)

    const [activeArtists, broadcastsThisMonth, hoursAgg, storageAgg] = await Promise.all([
      fastify.prisma.channel.count({
        where: { broadcasts: { some: {} } },
      }),
      fastify.prisma.broadcast.count({
        where: { startedAt: { gte: monthStart } },
      }),
      fastify.prisma.channel.aggregate({
        _sum: { totalLiveHours: true },
      }),
      fastify.prisma.user.aggregate({
        _sum: { storageUsedBytes: true },
      }),
    ])

    return {
      activeArtists,
      broadcastsThisMonth,
      totalHours: Math.round(hoursAgg._sum.totalLiveHours ?? 0),
      totalStorageBytes: Number(storageAgg._sum.storageUsedBytes ?? 0),
    }
  }
}

export default channelStatsRoute
