// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import {
  HandleParamSchema,
  MentionMutedResponseSchema,
  MentionSettingsSchema,
  MentionUnmutedResponseSchema,
  MentionsEnabledResponseSchema,
  MentionsEnabledSchema,
  MentionsInboxSchema,
  openApiBody,
  openApiResponse,
  openApiResponses,
  parseRouteParams,
} from '@tahti/shared'
import { requireAuth } from '../../plugins/auth.js'
import {
  listedMentionsWhere,
  mentionSourceSelect,
  resolveMentionSources,
} from '../../lib/mention-sources.js'
import { userName } from '../../lib/safe-names.js'
import { handlerValidatedBody } from '../../lib/handler-validated-body.js'

// M15 — artist mention preferences and mute management
const mentionRoutes: FastifyPluginAsync = async (fastify) => {
  // GET /api/me/mentions/settings — current preferences + muted list
  fastify.get(
    '/api/me/mentions/settings',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['mentions'],
        summary: 'Mention notification settings',
        description: 'Incoming-mention toggles plus the muted-handle list.',
        response: openApiResponse(MentionSettingsSchema, 'MentionSettings'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const row = await fastify.prisma.user.findUnique({
        where: { id: user.id },
        select: {
          mentionsEnabled: true,
          publicMentionsEnabled: true,
          mentionsMuted: {
            select: { target: { select: { username: true, displayName: true } } },
          },
        },
      })
      return reply.send({
        mentionsEnabled: row?.mentionsEnabled ?? true,
        publicMentionsEnabled: row?.publicMentionsEnabled ?? false,
        muted: (row?.mentionsMuted ?? []).map((m) => ({
          username: m.target.username,
          displayName: userName(m.target),
        })),
      })
    },
  )

  // GET /api/me/mentions — recent incoming mentions
  fastify.get(
    '/api/me/mentions',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['mentions'],
        summary: 'Incoming mentions inbox',
        description:
          'Recent mentions of the signed-in artist. Optional `?limit=` (1–50, default 20) is read in the handler, not by Fastify AJV.',
        response: openApiResponse(MentionsInboxSchema, 'MentionsInbox'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const query = request.query as { limit?: string }
      const asked = Number.parseInt(query.limit ?? '', 10)
      const limit = asked > 0 ? Math.min(asked, 50) : 20

      const mentions = await fastify.prisma.mention.findMany({
        where: listedMentionsWhere(user.id),
        orderBy: { createdAt: 'desc' },
        take: limit,
        select: mentionSourceSelect,
      })
      return reply.send({ mentions: await resolveMentionSources(fastify.prisma, mentions) })
    },
  )

  // PATCH /api/me/mentions/settings — toggle mentions on/off
  fastify.patch(
    '/api/me/mentions/settings',
    {
      ...handlerValidatedBody,
      preHandler: requireAuth,
      schema: {
        body: openApiBody(MentionsEnabledSchema, 'MentionsEnabled'),
        tags: ['mentions'],
        summary: 'Update mention notification settings',
        description:
          'Toggle `mentionsEnabled` and/or `publicMentionsEnabled`. JSON body is validated in the handler, not by Fastify AJV.',
        response: openApiResponse(MentionsEnabledResponseSchema, 'MentionsEnabledResponse'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const parsed = MentionsEnabledSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: parsed.error.issues[0]?.message ?? 'Invalid request body' })
      }
      const data: { mentionsEnabled?: boolean; publicMentionsEnabled?: boolean } = {}
      if (parsed.data.mentionsEnabled !== undefined) {
        data.mentionsEnabled = parsed.data.mentionsEnabled
      }
      if (parsed.data.publicMentionsEnabled !== undefined) {
        data.publicMentionsEnabled = parsed.data.publicMentionsEnabled
      }
      const updated = await fastify.prisma.user.update({
        where: { id: user.id },
        data,
        select: { mentionsEnabled: true, publicMentionsEnabled: true },
      })
      return reply.send(updated)
    },
  )

  // POST /api/me/mentions/mute/:handle — mute mentions from an artist
  fastify.post(
    '/api/me/mentions/mute/:handle',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['mentions'],
        summary: 'Mute mentions from an artist',
        description: 'Answers 201 `{ muted }` for the handle. Idempotent upsert.',
        response: openApiResponses([
          { status: 201, schema: MentionMutedResponseSchema, name: 'MentionMutedResponse' },
        ]),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const routeParams = parseRouteParams(HandleParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { handle } = routeParams

      const target = await fastify.prisma.user.findUnique({
        where: { username: handle },
        select: { id: true },
      })
      if (!target) return reply.status(404).send({ error: 'Artist not found' })
      if (target.id === user.id) return reply.status(400).send({ error: 'Cannot mute yourself' })

      await fastify.prisma.mentionMute.upsert({
        where: { muterId_targetUserId: { muterId: user.id, targetUserId: target.id } },
        create: { muterId: user.id, targetUserId: target.id },
        update: {},
      })
      return reply.status(201).send({ muted: handle })
    },
  )

  // DELETE /api/me/mentions/mute/:handle — unmute
  fastify.delete(
    '/api/me/mentions/mute/:handle',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['mentions'],
        summary: 'Unmute mentions from an artist',
        description: 'Answers 200 `{ unmuted }` for the handle. Missing mutes are a no-op.',
        response: openApiResponse(MentionUnmutedResponseSchema, 'MentionUnmutedResponse'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const routeParams = parseRouteParams(HandleParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { handle } = routeParams

      const target = await fastify.prisma.user.findUnique({
        where: { username: handle },
        select: { id: true },
      })
      if (!target) return reply.status(404).send({ error: 'Artist not found' })

      await fastify.prisma.mentionMute.deleteMany({
        where: { muterId: user.id, targetUserId: target.id },
      })
      return reply.send({ unmuted: handle })
    },
  )
}

export default mentionRoutes
