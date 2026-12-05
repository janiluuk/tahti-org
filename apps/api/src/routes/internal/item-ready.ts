// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import {
  ChatOkResponseSchema,
  ItemReadyWebhookSchema,
  openApiBody,
  openApiResponse,
} from '@tahti/shared'
import { config } from '../../config.js'
import { handlerValidatedBody } from '../../lib/handler-validated-body.js'

const itemReadyRoute: FastifyPluginAsync = async (fastify) => {
  fastify.post(
    '/internal/webhooks/item-ready',
    {
      ...handlerValidatedBody,
      schema: {
        body: openApiBody(ItemReadyWebhookSchema, 'ItemReadyWebhook'),
        response: openApiResponse(ChatOkResponseSchema, 'ChatOkResponse'),
      },
    },
    async (request, reply) => {
      const authHeader = request.headers['authorization']
      if (authHeader !== `Bearer ${config.internalSecret}`) {
        return reply.status(401).send({ error: 'Unauthorized' })
      }

      const parsed = ItemReadyWebhookSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }
      const { itemId } = parsed.data

      const item = await fastify.prisma.sound.findUnique({
        where: { id: itemId },
        select: { id: true },
      })

      if (!item) {
        return reply.status(404).send({ error: 'Sound not found' })
      }

      return reply.status(200).send({ ok: true })
    },
  )
}

export default itemReadyRoute
