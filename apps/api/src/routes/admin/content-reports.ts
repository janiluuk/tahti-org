// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import type { Prisma, PrismaClient } from '@tahti/db'
import {
  AdminContentReportListQuerySchema,
  AdminContentReportListSchema,
  AdminContentReportPatchSchema,
  AdminContentReportRowSchema,
  ContentReportIdParamSchema,
  openApiBody,
  openApiResponse,
  parseRouteParams,
} from '@tahti/shared'
import { notifyReporterOfOutcome } from '../../lib/content-report-notice.js'
import { requireBoard } from '../../plugins/auth.js'
import { userName } from '../../lib/safe-names.js'
import { resolveContentReportTarget } from '../../lib/content-report-target.js'

type ReportRow = {
  id: bigint
  targetType: string
  targetId: string
  reason: string
  details: string | null
  status: string
  resolvedById: string | null
  resolutionNote: string | null
  resolvedAt: Date | null
  createdAt: Date
  resolvedBy: { username: string; displayName: string } | null
}

/** A report row with what it points at, so the board can open it. The target
 * fields are null when the reported thing has since been removed. */
async function mapReportRow(prisma: PrismaClient, report: ReportRow) {
  const target = await resolveContentReportTarget(prisma, report.targetType, report.targetId)
  return {
    id: report.id.toString(),
    targetType: report.targetType,
    targetId: report.targetId,
    targetLabel: target?.label ?? null,
    targetUrl: target?.url ?? null,
    targetExcerpt: target?.excerpt ?? null,
    reason: report.reason,
    details: report.details,
    status: report.status,
    resolvedById: report.resolvedById,
    resolvedByDisplayName: report.resolvedBy ? userName(report.resolvedBy) : null,
    resolutionNote: report.resolutionNote,
    resolvedAt: report.resolvedAt,
    createdAt: report.createdAt,
  }
}

const adminContentReportRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/admin/content-reports',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        response: openApiResponse(AdminContentReportListSchema, 'AdminContentReportList'),
      },
    },
    async (request, reply) => {
      const parsed = AdminContentReportListQuerySchema.safeParse(request.query)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid query' })
      }
      const { page, limit, status, targetType } = parsed.data
      const where: Prisma.ContentReportWhereInput = {}
      if (status) where.status = status
      if (targetType) where.targetType = targetType

      const [total, rows] = await Promise.all([
        fastify.prisma.contentReport.count({ where }),
        fastify.prisma.contentReport.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * limit,
          take: limit,
          include: { resolvedBy: { select: { username: true, displayName: true } } },
        }),
      ])

      return reply.send({
        page,
        limit,
        total,
        reports: await Promise.all(rows.map((row) => mapReportRow(fastify.prisma, row))),
      })
    },
  )

  fastify.get(
    '/api/admin/content-reports/:id',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        response: openApiResponse(AdminContentReportRowSchema, 'AdminContentReportRow'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(ContentReportIdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })

      const report = await fastify.prisma.contentReport.findUnique({
        where: { id: routeParams.id },
        include: { resolvedBy: { select: { username: true, displayName: true } } },
      })
      if (!report) return reply.status(404).send({ error: 'Report not found' })

      return reply.send(await mapReportRow(fastify.prisma, report))
    },
  )

  fastify.patch(
    '/api/admin/content-reports/:id',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        body: openApiBody(AdminContentReportPatchSchema, 'AdminContentReportPatch'),
        response: openApiResponse(AdminContentReportRowSchema, 'AdminContentReportRow'),
      },
    },
    async (request, reply) => {
      const actor = request.sessionUser!
      const routeParams = parseRouteParams(ContentReportIdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })

      const parsed = AdminContentReportPatchSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: parsed.error.issues[0]?.message ?? 'Invalid request body' })
      }

      const existing = await fastify.prisma.contentReport.findUnique({
        where: { id: routeParams.id },
      })
      if (!existing) return reply.status(404).send({ error: 'Report not found' })

      const isResolving = parsed.data.status === 'ACTIONED' || parsed.data.status === 'DISMISSED'

      const report = await fastify.prisma.contentReport.update({
        where: { id: routeParams.id },
        data: {
          ...parsed.data,
          ...(isResolving
            ? { resolvedById: actor.id, resolvedAt: new Date() }
            : parsed.data.status
              ? { resolvedById: null, resolvedAt: null }
              : {}),
        },
        include: { resolvedBy: { select: { username: true, displayName: true } } },
      })

      const row = await mapReportRow(fastify.prisma, report)
      if (isResolving && existing.status !== parsed.data.status) {
        await notifyReporterOfOutcome(fastify.prisma, {
          reporterId: existing.reporterId,
          status: parsed.data.status as 'ACTIONED' | 'DISMISSED',
          targetLabel: row.targetLabel ?? null,
        })
      }
      return reply.send(row)
    },
  )
}

export default adminContentReportRoutes
