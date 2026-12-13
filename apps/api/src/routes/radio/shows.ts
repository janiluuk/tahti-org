// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { activeSlot, upcomingSlots } from '@tahti/db'
import { RadioShowsResponseSchema, TAHTI_RADIO_SLUG, openApiResponse } from '@tahti/shared'

const UPCOMING_LIMIT = 8

const radioShowsRoute: FastifyPluginAsync = async (fastify) => {
  // Public — a curated station's named shows: the one on air, the next
  // airings and the weekly slots. Tahti Radio unless another slug is given.
  fastify.get<{ Querystring: { channel?: string } }>(
    '/api/v1/radio/shows',
    {
      schema: {
        tags: ['radio'],
        description: "A station's named shows, the one on air and the next airings",
        response: openApiResponse(RadioShowsResponseSchema, 'RadioShows'),
      },
    },
    async (request, reply) => {
      const slug = request.query.channel?.trim() || TAHTI_RADIO_SLUG
      const themes = await fastify.prisma.radioShowTheme.findMany({
        where: { channel: { slug } },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          name: true,
          description: true,
          coverUrl: true,
          slots: {
            orderBy: [{ dayOfWeek: 'asc' }, { startMinute: 'asc' }],
            select: { dayOfWeek: true, startMinute: true, durationMinutes: true },
          },
        },
      })
      const now = new Date()
      let onAir = null
      for (const theme of themes) {
        const on = activeSlot(theme.slots, now)
        if (on) {
          onAir = {
            id: theme.id,
            name: theme.name,
            description: theme.description,
            coverUrl: theme.coverUrl,
            endsAt: on.endsAt.toISOString(),
          }
          break
        }
      }
      const upcoming = themes
        .flatMap((theme) =>
          upcomingSlots(theme.slots, now, UPCOMING_LIMIT).map((airing) => ({
            showId: theme.id,
            name: theme.name,
            description: theme.description,
            coverUrl: theme.coverUrl,
            startsAt: airing.startsAt.toISOString(),
            endsAt: airing.endsAt.toISOString(),
          })),
        )
        .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
        .slice(0, UPCOMING_LIMIT)
      reply.header('Cache-Control', 'public, max-age=60')
      return reply.send({ onAir, upcoming, shows: themes })
    },
  )
}

export default radioShowsRoute
