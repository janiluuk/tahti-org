// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import {
  AdminRightsCheckClearSchema,
  AdminRightsCheckIdParamSchema,
  AdminRightsCheckListQuerySchema,
  AdminRightsCheckListSchema,
  openApiResponse,
  parseRouteParams,
  RIGHTS_CHECK_OUTCOMES,
  safeDisplayName,
  type AdminRightsCheck,
} from '@tahti/shared'
import type { Prisma } from '@tahti/db'
import { requireBoard } from '../../plugins/auth.js'
import { auditLog } from '../../lib/audit.js'
import { mediaQueue } from '../../lib/queue.js'

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

const adminRightsCheckRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/admin/rights-checks',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        description:
          'Copyright screening results: tracks held on a match, matches and store clues to review, and 30-day counts.',
        response: openApiResponse(AdminRightsCheckListSchema, 'AdminRightsCheckList'),
      },
    },
    async (request, reply) => {
      const parsed = AdminRightsCheckListQuerySchema.safeParse(request.query)
      if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message })
      const { view, limit } = parsed.data
      const where: Prisma.RightsCheckWhereInput =
        view === 'held'
          ? { blocking: true, clearedAt: null }
          : view === 'review'
            ? { outcome: { in: ['MATCH', 'SIGNALS', 'ERROR'] } }
            : {}
      const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
      const [rows, grouped, heldCount, checkingCount] = await Promise.all([
        fastify.prisma.rightsCheck.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          take: limit,
          include: { sound: { select: { rightsState: true } } },
        }),
        fastify.prisma.rightsCheck.groupBy({
          by: ['outcome'],
          where: { createdAt: { gte: since } },
          _count: { _all: true },
        }),
        fastify.prisma.sound.count({ where: { rightsState: 'HELD' } }),
        fastify.prisma.sound.count({ where: { rightsState: 'CHECKING' } }),
      ])
      const owners = await fastify.prisma.user.findMany({
        where: { id: { in: [...new Set(rows.map((row) => row.ownerUserId))] } },
        select: { id: true, username: true, displayName: true },
      })
      const ownerById = new Map(owners.map((owner) => [owner.id, owner]))
      const counts = Object.fromEntries(RIGHTS_CHECK_OUTCOMES.map((outcome) => [outcome, 0]))
      for (const group of grouped) counts[group.outcome] = group._count._all
      const items: AdminRightsCheck[] = rows.map((row) => {
        const match = row.matches ? record(row.matches) : null
        const signals = record(row.signals)
        const owner = ownerById.get(row.ownerUserId)
        return {
          id: row.id,
          subjectType: row.subjectType,
          subjectId: row.subjectId,
          soundId: row.soundId,
          title: row.title,
          contentType: row.contentType,
          provider: row.provider,
          outcome: row.outcome,
          blocking: row.blocking,
          topScore: row.topScore,
          match: match
            ? {
                title: text(match.title),
                artist: text(match.artist),
                recordingId: text(match.recordingId),
              }
            : null,
          signals: {
            isrc: text(signals.isrc),
            label: text(signals.label),
            storeMarkers: Array.isArray(signals.storeMarkers)
              ? signals.storeMarkers.filter(
                  (marker): marker is string => typeof marker === 'string',
                )
              : [],
          },
          owner: owner
            ? {
                username: owner.username,
                displayName: safeDisplayName(owner.displayName, owner.username),
              }
            : null,
          rightsState: row.sound?.rightsState ?? null,
          clearedAt: row.clearedAt?.toISOString() ?? null,
          createdAt: row.createdAt.toISOString(),
        }
      })
      return reply.send({ items, counts, heldCount, checkingCount })
    },
  )

  fastify.post(
    '/api/admin/rights-checks/:id/clear',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        description:
          'The board clears a held track after review: the hold lifts, and a held upload is released with its usual notice.',
        response: openApiResponse(AdminRightsCheckClearSchema, 'AdminRightsCheckClear'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(AdminRightsCheckIdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const actor = request.sessionUser!
      const check = await fastify.prisma.rightsCheck.findUnique({
        where: { id: routeParams.id },
        include: { sound: { select: { rightsState: true } } },
      })
      if (!check) return reply.status(404).send({ error: 'Rights check not found' })
      if (!check.blocking && check.outcome !== 'ERROR') {
        return reply.status(409).send({ error: 'This check is not holding anything' })
      }
      if (!check.clearedAt) {
        await fastify.prisma.rightsCheck.update({
          where: { id: check.id },
          data: { clearedAt: new Date(), clearedById: actor.id },
        })
      }
      const state = check.sound?.rightsState
      if (
        check.subjectType === 'SOUND' &&
        check.soundId &&
        (state === 'HELD' || state === 'CHECKING')
      ) {
        await mediaQueue.add('rights-scan', {
          subjectType: 'SOUND',
          subjectId: check.soundId,
          release: true,
        })
      }
      await auditLog(fastify.prisma, {
        action: 'RIGHTS_CHECK_CLEAR',
        actorId: actor.id,
        targetId: check.ownerUserId,
        meta: {
          rightsCheckId: check.id,
          subjectType: check.subjectType,
          subjectId: check.subjectId,
          title: check.title,
          outcome: check.outcome,
        },
      })
      return reply.send({ cleared: true as const })
    },
  )
}

export default adminRightsCheckRoutes
