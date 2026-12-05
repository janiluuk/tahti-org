// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { notifyBoardOfContentReport } from '@tahti/db'
import { createHash } from 'node:crypto'
import {
  SubmitContentReportResponseSchema,
  SubmitContentReportSchema,
  clientIpFromHeaders,
  openApiBody,
  openApiResponse,
} from '@tahti/shared'
import { config } from '../../config.js'
import { resolveContentReportTarget } from '../../lib/content-report-target.js'
import { handlerValidatedBody } from '../../lib/handler-validated-body.js'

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
        },
      })

      await notifyBoardOfContentReport(fastify.prisma, { label: target.label, reason }).catch(
        (err: unknown) => fastify.log.warn({ err }, 'content report board notice failed'),
      )

      return reply.status(201).send({ ok: true as const, reportId: report.id.toString() })
    },
  )
}

export default reportsRoute
