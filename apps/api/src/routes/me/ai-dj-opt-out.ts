// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { AiDjOptOutSchema, openApiBody, openApiResponse } from '@tahti/shared'
import { requireAuth } from '../../plugins/auth.js'

// An artist can keep the AI DJ from introducing their tracks or talking about
// them on Tahti stations. Takes effect on the next playlist fetch.
const meAiDjOptOut: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/me/channel/ai-dj',
    {
      preHandler: requireAuth,
      schema: { response: openApiResponse(AiDjOptOutSchema, 'AiDjOptOut') },
    },
    async (request, reply) => {
      const channel = await fastify.prisma.channel.findUnique({
        where: { userId: request.sessionUser!.id },
        select: { aiDjOptOut: true },
      })
      if (!channel) return reply.status(404).send({ error: 'Channel not found' })
      return reply.send({ optOut: channel.aiDjOptOut })
    },
  )

  fastify.patch(
    '/api/me/channel/ai-dj',
    {
      preHandler: requireAuth,
      schema: {
        body: openApiBody(AiDjOptOutSchema, 'AiDjOptOutBody'),
        response: openApiResponse(AiDjOptOutSchema, 'AiDjOptOut'),
      },
    },
    async (request, reply) => {
      const parsed = AiDjOptOutSchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ error: 'Invalid request body' })
      const channel = await fastify.prisma.channel.findUnique({
        where: { userId: request.sessionUser!.id },
        select: { id: true },
      })
      if (!channel) return reply.status(404).send({ error: 'Channel not found' })
      const updated = await fastify.prisma.channel.update({
        where: { id: channel.id },
        data: { aiDjOptOut: parsed.data.optOut },
        select: { aiDjOptOut: true },
      })
      if (parsed.data.optOut) {
        await fastify.prisma.songRequest.updateMany({
          where: {
            status: 'PENDING',
            soundId: {
              in: (
                await fastify.prisma.sound.findMany({
                  where: { channelId: channel.id },
                  select: { id: true },
                })
              ).map((s) => s.id),
            },
          },
          data: { status: 'DECLINED' },
        })
      }
      return reply.send({ optOut: updated.aiDjOptOut })
    },
  )
}

export default meAiDjOptOut
