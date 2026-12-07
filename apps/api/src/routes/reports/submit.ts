// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { notifyBoardOfContentReport } from '@tahti/db'
import { createHash } from 'node:crypto'
import {
  MyContentReportListSchema,
  SubmitContentReportResponseSchema,
  SubmitContentReportSchema,
  clientIpFromHeaders,
  openApiBody,
  openApiResponse,
} from '@tahti/shared'
import { config } from '../../config.js'
import { resolveContentReportTarget } from '../../lib/content-report-target.js'
import { handlerValidatedBody } from '../../lib/handler-validated-body.js'
import { requireAuth } from '../../plugins/auth.js'

// Platform-level abuse-report queue — previously entirely missing (only artist-side
// chat moderation existed via ChatBan/ChannelModerator). No account required to
// report, matching the anonymous-by-default listener model elsewhere in the product.
function dailySalt(): string {
  const day = new Date().toISOString().slice(0, 10)
  return createHash('sha256').update(`${config.internalSecret}:${day}`).digest('hex')
}

const reportsRoute: FastifyPluginAsync = async (fastify) => {
  fastify.post(
    '/api/v1/reports',
    {
      ...handlerValidatedBody,
      schema: {
        body: openApiBody(SubmitContentReportSchema, 'SubmitContentReport'),
        tags: ['reports'],
        description:
          'Report a channel, release, sound item, collection or comment for review (auth optional)',
        response: openApiResponse(SubmitContentReportResponseSchema, 'SubmitContentReportResponse'),
      },
    },
    async (request, reply) => {
      const parsed = SubmitContentReportSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message ?? 'Invalid request body',
        })
      }
      const { targetType, targetId, reason, details } = parsed.data

      const target = await resolveContentReportTarget(fastify.prisma, targetType, targetId)
      if (!target) return reply.status(404).send({ error: 'Nothing to report there' })

      const clientIp = clientIpFromHeaders(request.headers, request.ip ?? '')
      const reporterIpHash = createHash('sha256').update(`${clientIp}:${dailySalt()}`).digest('hex')

      // One open report per reporter and target: pressing Send again (or a
      // script doing so) must not flood the board's queue. The hash rotates
      // daily, so this only folds repeats made on the same day.
      const duplicate = await fastify.prisma.contentReport.findFirst({
        where: {
          targetType,
          targetId,
          reporterIpHash,
          status: { in: ['OPEN', 'REVIEWING'] },
        },
        select: { id: true },
      })
      if (duplicate) {
        return reply.status(200).send({ ok: true as const, reportId: duplicate.id.toString() })
      }

      const report = await fastify.prisma.contentReport.create({
        data: {
          targetType,
          targetId,
          reason,
          details: details ?? null,
          reporterIpHash,
          reporterId: request.sessionUser?.id ?? null,
        },
      })

      await notifyBoardOfContentReport(fastify.prisma, { label: target.label, reason }).catch(
        (err: unknown) => fastify.log.warn({ err }, 'content report board notice failed'),
      )

      return reply.status(201).send({ ok: true as const, reportId: report.id.toString() })
    },
  )

  fastify.get(
    '/api/me/reports',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['reports'],
        description: 'Reports the signed-in user filed, newest first, with their status.',
        response: openApiResponse(MyContentReportListSchema, 'MyContentReportList'),
      },
    },
    async (request, reply) => {
      const rows = await fastify.prisma.contentReport.findMany({
        where: { reporterId: request.sessionUser!.id },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: {
          id: true,
          targetType: true,
          targetId: true,
          reason: true,
          status: true,
          createdAt: true,
          resolvedAt: true,
        },
      })
      const reports = await Promise.all(
        rows.map(async (row) => {
          const target = await resolveContentReportTarget(
            fastify.prisma,
            row.targetType,
            row.targetId,
          ).catch(() => null)
          return {
            id: row.id.toString(),
            targetType: row.targetType,
            targetLabel: target?.label ?? null,
            targetUrl: target?.url ?? null,
            reason: row.reason,
            status: row.status,
            createdAt: row.createdAt,
            resolvedAt: row.resolvedAt,
          }
        }),
      )
      return reply.send({ reports })
    },
  )

  // Reports about the signed-in artist's own channel, tracks, releases and
  // collections: what was reported and where it stands. Never who reported it,
  // their details or the board's note.
  fastify.get(
    '/api/me/reports/about-me',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['reports'],
        description:
          "Reports filed about the signed-in user's channel, tracks, releases and collections, newest first, with their status. No reporter, details or board note.",
        response: openApiResponse(MyContentReportListSchema, 'MyContentReportList'),
      },
    },
    async (request, reply) => {
      const userId = request.sessionUser!.id
      const [channel, sounds, releases, collections] = await Promise.all([
        fastify.prisma.channel.findUnique({ where: { userId }, select: { id: true, slug: true } }),
        fastify.prisma.sound.findMany({ where: { channel: { userId } }, select: { id: true } }),
        fastify.prisma.release.findMany({ where: { userId }, select: { id: true } }),
        fastify.prisma.collection.findMany({ where: { userId }, select: { id: true, slug: true } }),
      ])
      const or = [
        ...(channel
          ? [{ targetType: 'CHANNEL' as const, targetId: { in: [channel.id, channel.slug] } }]
          : []),
        { targetType: 'SOUND_ITEM' as const, targetId: { in: sounds.map((s) => s.id) } },
        { targetType: 'RELEASE' as const, targetId: { in: releases.map((r) => r.id) } },
        {
          targetType: 'COLLECTION' as const,
          targetId: { in: collections.flatMap((c) => [c.id, c.slug]) },
        },
      ]
      const rows = await fastify.prisma.contentReport.findMany({
        where: { OR: or },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: {
          id: true,
          targetType: true,
          targetId: true,
          reason: true,
          status: true,
          createdAt: true,
          resolvedAt: true,
        },
      })
      const reports = await Promise.all(
        rows.map(async (row) => {
          const target = await resolveContentReportTarget(
            fastify.prisma,
            row.targetType,
            row.targetId,
          ).catch(() => null)
          return {
            id: row.id.toString(),
            targetType: row.targetType,
            targetLabel: target?.label ?? null,
            targetUrl: target?.url ?? null,
            reason: row.reason,
            status: row.status,
            createdAt: row.createdAt,
            resolvedAt: row.resolvedAt,
          }
        }),
      )
      return reply.send({ reports })
    },
  )
}

export default reportsRoute
