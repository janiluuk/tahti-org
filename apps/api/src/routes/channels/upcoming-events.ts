// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import {
  eventHostedWhere,
  eventVisibilityWhere,
  participantInclude,
  serializeArtistEvent,
} from '../../lib/artist-event.js'
import {
  UpcomingEventListSchema,
  UpcomingEventsQuerySchema,
  openApiResponse,
  safeDisplayName,
} from '@tahti/shared'
import { availableUserWhere } from '../../lib/listed-artist.js'

// GET /api/v1/events/upcoming — public, every artist's next events, soonest first
const upcomingEventsRoute: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/v1/events/upcoming',
    {
      schema: {
        tags: ['channel'],
        description:
          'Upcoming public events across all available artists, soonest first (front page "Coming up"); hosted=artists or listings keeps only artists\' own events or imported city listings.',
        response: openApiResponse(UpcomingEventListSchema, 'UpcomingEventList'),
      },
    },
    async (request, reply) => {
      const parsed = UpcomingEventsQuerySchema.safeParse(request.query)
      if (!parsed.success) return reply.status(400).send({ error: 'Invalid query' })

      const events = await fastify.prisma.artistEvent.findMany({
        where: {
          startAt: { gte: new Date() },
          status: 'PUBLISHED',
          user: availableUserWhere,
          ...eventHostedWhere(parsed.data.hosted),
          ...eventVisibilityWhere(request.sessionUser?.id),
        },
        orderBy: { startAt: 'asc' },
        take: parsed.data.limit,
        include: {
          ...participantInclude,
          user: {
            select: {
              username: true,
              displayName: true,
              avatarUrl: true,
              channel: { select: { slug: true } },
            },
          },
        },
      })

      return reply.send(
        events.map(({ user, ...event }) => ({
          ...serializeArtistEvent(event),
          artistDisplayName: safeDisplayName(user.displayName, user.username),
          artistUsername: user.username,
          channelSlug: user.channel?.slug ?? null,
          avatarUrl: user.avatarUrl ?? null,
        })),
      )
    },
  )
}

export default upcomingEventsRoute
