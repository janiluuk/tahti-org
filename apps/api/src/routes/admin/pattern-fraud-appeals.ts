// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import {
  AdminPatternFraudAppealListQuerySchema,
  AdminPatternFraudAppealListSchema,
  AdminPatternFraudAppealPatchSchema,
  AdminPatternFraudAppealRowSchema,
  PatternFraudAppealIdParamSchema,
  openApiBody,
  openApiResponse,
  parseRouteParams,
} from '@tahti/shared'
import { requireBoard } from '../../plugins/auth.js'
import { userName } from '../../lib/safe-names.js'
import { notifyArtistOfPatternFraudAppealOutcome } from '../../lib/pattern-fraud-appeal-notice.js'

const adminPatternFraudAppealsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/admin/pattern-fraud-appeals',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        response: openApiResponse(AdminPatternFraudAppealListSchema, 'AdminPatternFraudAppealList'),
      },
    },
    async (request, reply) => {
      const parsed = AdminPatternFraudAppealListQuerySchema.safeParse(request.query)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid query' })
      }
      const appeals = await fastify.prisma.patternFraudAppeal.findMany({
        where: parsed.data.status ? { status: parsed.data.status } : undefined,
        orderBy: { createdAt: 'desc' },
        take: parsed.data.limit,
        include: {
          channel: { select: { slug: true } },
          artist: { select: { id: true, username: true, displayName: true } },
        },
      })
      return reply.send({
        appeals: appeals.map((a) => ({
          id: a.id,
          code: a.code,
          body: a.body,
          status: a.status,
          channelId: a.channelId,
          channelSlug: a.channel.slug,
          artistId: a.artistId,
          artistUsername: a.artist.username,
          artistDisplayName: userName(a.artist),
          resolutionNote: a.resolutionNote,
          resolvedAt: a.resolvedAt,
          createdAt: a.createdAt,
          updatedAt: a.updatedAt,
        })),
      })
    },
  )

  fastify.patch(
    '/api/admin/pattern-fraud-appeals/:id',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        body: openApiBody(AdminPatternFraudAppealPatchSchema, 'AdminPatternFraudAppealPatch'),
        response: openApiResponse(AdminPatternFraudAppealRowSchema, 'AdminPatternFraudAppeal'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(PatternFraudAppealIdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const parsed = AdminPatternFraudAppealPatchSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: parsed.error.issues[0]?.message ?? 'Invalid request' })
      }

      const existing = await fastify.prisma.patternFraudAppeal.findUnique({
        where: { id: routeParams.id },
      })
      if (!existing) return reply.status(404).send({ error: 'Appeal not found' })

      const nextStatus = parsed.data.status ?? existing.status
      const closing = nextStatus === 'ACTIONED' || nextStatus === 'DISMISSED'
      const wasClosed = existing.status === 'ACTIONED' || existing.status === 'DISMISSED'

      const appeal = await fastify.prisma.patternFraudAppeal.update({
        where: { id: routeParams.id },
        data: {
          ...(parsed.data.status !== undefined ? { status: parsed.data.status } : {}),
          ...(parsed.data.resolutionNote !== undefined
            ? { resolutionNote: parsed.data.resolutionNote }
            : {}),
          ...(closing
            ? {
                resolvedById: request.sessionUser!.id,
                resolvedAt: existing.resolvedAt ?? new Date(),
              }
            : {}),
        },
        include: {
          channel: { select: { slug: true } },
          artist: { select: { id: true, username: true, displayName: true } },
        },
      })
      if (closing && (!wasClosed || nextStatus !== existing.status)) {
        try {
          await notifyArtistOfPatternFraudAppealOutcome(fastify.prisma, {
            artistId: appeal.artistId,
            status: nextStatus as 'ACTIONED' | 'DISMISSED',
            resolutionNote: appeal.resolutionNote,
          })
        } catch (err) {
          request.log.warn({ err, appealId: appeal.id }, 'appeal outcome notice failed')
        }
      }

      return reply.send({
        id: appeal.id,
        code: appeal.code,
        body: appeal.body,
        status: appeal.status,
        channelId: appeal.channelId,
        channelSlug: appeal.channel.slug,
        artistId: appeal.artistId,
        artistUsername: appeal.artist.username,
        artistDisplayName: userName(appeal.artist),
        resolutionNote: appeal.resolutionNote,
        resolvedAt: appeal.resolvedAt,
        createdAt: appeal.createdAt,
        updatedAt: appeal.updatedAt,
      })
    },
  )
}

export default adminPatternFraudAppealsRoutes
