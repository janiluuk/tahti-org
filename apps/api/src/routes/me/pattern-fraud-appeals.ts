// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import {
  CreatePatternFraudAppealSchema,
  PatternFraudAppealListSchema,
  openApiBody,
  openApiResponse,
  openApiResponses,
} from '@tahti/shared'
import { notifyBoardOfPatternFraudAppeal } from '../../lib/pattern-fraud-appeal-notice.js'
import { requireArtist } from '../../plugins/auth.js'
import { handlerValidatedBody } from '../../lib/handler-validated-body.js'

const MY_APPEALS_LIMIT = 50

const myPatternFraudAppealsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/me/pattern-fraud-appeals',
    {
      preHandler: requireArtist,
      schema: {
        tags: ['studio'],
        description: 'Appeals the artist filed after a pattern-fraud flag',
        response: openApiResponse(PatternFraudAppealListSchema, 'PatternFraudAppealList'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const channel = request.channel!
      const appeals = await fastify.prisma.patternFraudAppeal.findMany({
        where: { artistId: user.id },
        orderBy: { createdAt: 'desc' },
        take: MY_APPEALS_LIMIT,
      })
      return reply.send({
        appeals: appeals.map((a) => ({
          id: a.id,
          code: a.code,
          body: a.body,
          status: a.status,
          channelId: a.channelId,
          channelSlug: channel.id === a.channelId ? channel.slug : undefined,
          resolutionNote: a.resolutionNote,
          resolvedAt: a.resolvedAt,
          createdAt: a.createdAt,
          updatedAt: a.updatedAt,
        })),
      })
    },
  )

  fastify.post(
    '/api/me/pattern-fraud-appeals',
    {
      ...handlerValidatedBody,
      preHandler: requireArtist,
      schema: {
        body: openApiBody(CreatePatternFraudAppealSchema, 'CreatePatternFraudAppeal'),
        tags: ['studio'],
        description: 'File an appeal for a PATTERN_FRAUD_FLAGGED notice on the artist channel',
        response: openApiResponses([
          {
            status: 201,
            schema: PatternFraudAppealListSchema.shape.appeals.element,
            name: 'PatternFraudAppeal',
          },
        ]),
      },
    },
    async (request, reply) => {
      const parsed = CreatePatternFraudAppealSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: parsed.error.issues[0]?.message ?? 'Invalid request' })
      }
      const user = request.sessionUser!
      const channel = request.channel!

      const open = await fastify.prisma.patternFraudAppeal.findFirst({
        where: {
          artistId: user.id,
          channelId: channel.id,
          code: parsed.data.code,
          status: { in: ['OPEN', 'REVIEWING'] },
        },
        select: { id: true },
      })
      if (open) {
        return reply.status(409).send({ error: 'An open appeal for this code already exists' })
      }

      const appeal = await fastify.prisma.patternFraudAppeal.create({
        data: {
          artistId: user.id,
          channelId: channel.id,
          code: parsed.data.code,
          body: parsed.data.body,
        },
      })
      try {
        await notifyBoardOfPatternFraudAppeal(fastify.prisma, {
          artistId: user.id,
          channelSlug: channel.slug,
          code: appeal.code,
        })
      } catch (err) {
        request.log.warn({ err, appealId: appeal.id }, 'appeal board notice failed')
      }

      return reply.status(201).send({
        id: appeal.id,
        code: appeal.code,
        body: appeal.body,
        status: appeal.status,
        channelId: appeal.channelId,
        channelSlug: channel.slug,
        resolutionNote: appeal.resolutionNote,
        resolvedAt: appeal.resolvedAt,
        createdAt: appeal.createdAt,
        updatedAt: appeal.updatedAt,
      })
    },
  )
}

export default myPatternFraudAppealsRoutes
