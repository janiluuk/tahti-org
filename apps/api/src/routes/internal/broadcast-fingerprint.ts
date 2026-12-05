// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import {
  BroadcastFingerprintSegmentBodySchema,
  BroadcastIdParamSchema,
  ChatOkResponseSchema,
  openApiBody,
  openApiResponse,
  parseRouteParams,
} from '@tahti/shared'
import { config } from '../../config.js'
import { appendBroadcastFingerprintSegment } from '../../lib/broadcast-fingerprint.js'
import { enrichFingerprintSegmentFromAcrcloud } from '../../lib/fingerprint-segment-enrich.js'
import { handlerValidatedBody } from '../../lib/handler-validated-body.js'

const broadcastFingerprintInternalRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.post(
    '/internal/broadcast/:broadcastId/fingerprint-segment',
    {
      ...handlerValidatedBody,
      schema: {
        body: openApiBody(BroadcastFingerprintSegmentBodySchema, 'BroadcastFingerprintSegmentBody'),
        tags: ['internal'],
        description: 'STREAM-008: ingest sidecar posts chromaprint segments during live broadcast',
        response: openApiResponse(ChatOkResponseSchema, 'ChatOkResponse'),
      },
    },
    async (request, reply) => {
      const authHeader = request.headers.authorization
      if (authHeader !== `Bearer ${config.internalSecret}`) {
        return reply.status(401).send({ error: 'Unauthorized' })
      }

      const routeParams = parseRouteParams(BroadcastIdParamSchema, request.params)
      if (!routeParams) {
        return reply.status(400).send({ error: 'Invalid path parameters' })
      }

      const parsed = BroadcastFingerprintSegmentBodySchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }

      const broadcast = await fastify.prisma.broadcast.findUnique({
        where: { id: routeParams.broadcastId },
        select: { id: true, endedAt: true, channel: { select: { userId: true } } },
      })
      if (!broadcast) {
        return reply.status(404).send({ error: 'Broadcast not found' })
      }
      if (broadcast.endedAt) {
        return reply.status(409).send({ error: 'Broadcast ended' })
      }

      const durationSec = parsed.data.durationSec ?? 12
      const enriched = await enrichFingerprintSegmentFromAcrcloud(
        {
          offsetSec: parsed.data.offsetSec,
          durationSec,
          fingerprint: parsed.data.fingerprint,
        },
        parsed.data.audioSampleBase64,
        fastify.prisma,
        broadcast.channel.userId,
      )

      await appendBroadcastFingerprintSegment(routeParams.broadcastId, enriched)
      return reply.send({ ok: true })
    },
  )
}

export default broadcastFingerprintInternalRoutes
