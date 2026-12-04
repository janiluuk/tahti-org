// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import {
  AdminEventListingPatchSchema,
  AdminEventImportQueuedSchema,
  AdminEventListingResponseSchema,
  ArtistEventIdParamSchema,
  openApiBody,
  openApiResponse,
  openApiResponses,
  parseRouteParams,
} from '@tahti/shared'
import { requireBoard } from '../../plugins/auth.js'
import { auditLog } from '../../lib/audit.js'
import { enqueueEventImportNow } from '../../lib/event-import-queue.js'

const adminEventListingRoutes: FastifyPluginAsync = async (fastify) => {
  // PATCH /api/admin/events/:id/listing — the board hides an imported city
  // listing (it goes back to draft and the daily import never republishes
  // it) or shows it again.
  fastify.patch(
    '/api/admin/events/:id/listing',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        description:
          'Hide an imported event listing from public lists, or show it again. Only events imported from an outside calendar.',
        body: openApiBody(AdminEventListingPatchSchema, 'AdminEventListingPatch'),
        response: openApiResponse(AdminEventListingResponseSchema, 'AdminEventListing'),
      },
    },
    async (request, reply) => {
      const params = parseRouteParams(ArtistEventIdParamSchema, request.params)
      if (!params) return reply.status(400).send({ error: 'Invalid path parameters' })
      const parsed = AdminEventListingPatchSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }
      const event = await fastify.prisma.artistEvent.findUnique({
        where: { id: params.id },
        select: { id: true, status: true, externalSource: true, publishedAt: true, title: true },
      })
      if (!event) return reply.status(404).send({ error: 'Event not found' })
      if (!event.externalSource) {
        return reply.status(409).send({
          error: "Only imported listings can be hidden here; an artist's own event is theirs",
        })
      }
      if (event.status === 'CANCELLED') {
        return reply.status(409).send({ error: 'The organiser cancelled this event' })
      }

      const { hidden } = parsed.data
      const now = new Date()
      const updated = await fastify.prisma.artistEvent.update({
        where: { id: event.id },
        data: hidden
          ? { status: 'DRAFT', publishedAt: event.publishedAt ?? now }
          : { status: 'PUBLISHED', publishedAt: event.publishedAt ?? now },
        select: { id: true, status: true },
      })
      if ((event.status === 'DRAFT') !== hidden) {
        await auditLog(fastify.prisma, {
          action: hidden ? 'EVENT_LISTING_HIDDEN' : 'EVENT_LISTING_SHOWN',
          actorId: request.sessionUser!.id,
          targetId: event.id,
          meta: { title: event.title, source: event.externalSource },
        })
      }
      return reply.send({ id: updated.id, status: updated.status, hidden })
    },
  )

  // POST /api/admin/events/import — run the daily city event import now
  // instead of waiting for 03:35 (after a deploy, or to pick up a change).
  fastify.post(
    '/api/admin/events/import',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        description:
          'Queue the city event import (Linked Events) now. Clicks within ten minutes share one job.',
        response: openApiResponses([
          { status: 202, schema: AdminEventImportQueuedSchema, name: 'AdminEventImportQueued' },
        ]),
      },
    },
    async (request, reply) => {
      try {
        const jobId = await enqueueEventImportNow()
        return reply.status(202).send({ queued: true, jobId })
      } catch (err) {
        request.log.error({ err }, 'could not queue the event import')
        return reply.status(503).send({ error: 'Could not queue the import. Try again.' })
      }
    },
  )
}

export default adminEventListingRoutes
