// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { Prisma } from '@tahti/db'
import type { z } from 'zod'
import {
  AdminListeningQuerySchema,
  AdminListeningResponseSchema,
  openApiResponse,
} from '@tahti/shared'
import { requireBoard } from '../../plugins/auth.js'
import { cachedAdminStat } from '../../lib/admin-stats-cache.js'
import { toShares } from '../../lib/listen-audience.js'
import { buildPlatformListenerGeo } from '../../lib/listener-geo.js'
import { userName } from '../../lib/safe-names.js'

const TOP_CHANNELS = 10

// Platform-wide listening for the board: how much people listen on Tahti,
// where, and which channels they spend the time with. Bots are left out.
const adminStatsListeningRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/admin/stats/listening',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        description:
          'Platform listening: listens, minutes, signed-in listeners, share by surface and top channels by minutes',
        response: openApiResponse(AdminListeningResponseSchema, 'AdminListening'),
      },
    },
    async (request, reply) => {
      const parsed = AdminListeningQuerySchema.safeParse(request.query)
      if (!parsed.success) return reply.status(400).send({ error: 'Invalid range' })
      const { range } = parsed.data
      return reply.send(await cachedAdminStat(`listening:${range}`, () => loadListening(range)))
    },
  )

  async function loadListening(range: z.infer<typeof AdminListeningQuerySchema>['range']) {
    const since = range === 'all' ? undefined : new Date(Date.now() - Number(range) * 24 * 3600_000)
    const where = { isBot: false, ...(since ? { startedAt: { gte: since } } : {}) }

    const sinceSql = since ? Prisma.sql`AND "startedAt" >= ${since}` : Prisma.empty
    const [perChannel, surfaceRows, signedIn, geo] = await Promise.all([
      fastify.prisma.$queryRaw<{ channelId: string; seconds: number; listens: number }[]>`
          SELECT "channelId",
                 SUM(GREATEST(0, EXTRACT(EPOCH FROM ("lastSeenAt" - "startedAt")),
                              COALESCE("maxPositionSec", 0)))::float8 AS seconds,
                 COUNT(*)::int AS listens
          FROM "engagement"."ListenSession"
          WHERE NOT "isBot" ${sinceSql}
          GROUP BY "channelId"
        `,
      fastify.prisma.listenSession.groupBy({
        by: ['source'],
        where,
        _count: { _all: true },
      }),
      fastify.prisma.$queryRaw<[{ count: number }]>`
          SELECT COUNT(DISTINCT "byUserId")::int AS count
          FROM "engagement"."ListenSession"
          WHERE NOT "isBot" ${sinceSql}
        `.then((result) => result[0]?.count ?? 0),
      buildPlatformListenerGeo(
        fastify.prisma,
        range === 'all' ? 'all' : range === '7' ? '7d' : '30d',
      ),
    ])

    let seconds = 0
    let listens = 0
    for (const row of perChannel) {
      seconds += row.seconds
      listens += row.listens
    }
    const top = [...perChannel].sort((a, b) => b.seconds - a.seconds).slice(0, TOP_CHANNELS)
    const channels = await fastify.prisma.channel.findMany({
      where: { id: { in: top.map((row) => row.channelId) } },
      select: { id: true, slug: true, user: { select: { username: true, displayName: true } } },
    })
    const channelById = new Map(channels.map((channel) => [channel.id, channel]))

    return {
      range,
      listens,
      minutes: Math.round(seconds / 60),
      signedInListeners: signedIn,
      geo,
      surfaces: toShares(
        surfaceRows.map((row) => ({ name: row.source, count: row._count._all })),
        1,
      ).items,
      topChannels: top.flatMap((entry) => {
        const channel = channelById.get(entry.channelId)
        return channel
          ? [
              {
                slug: channel.slug,
                name: userName(channel.user),
                minutes: Math.round(entry.seconds / 60),
                listens: entry.listens,
              },
            ]
          : []
      }),
    }
  }
}

export default adminStatsListeningRoutes
