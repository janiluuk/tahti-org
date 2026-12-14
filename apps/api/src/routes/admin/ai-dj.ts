// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import type { Prisma, PrismaClient } from '@tahti/db'
import { AI_DJ_PLATFORM_STATION_SLUGS } from '@tahti/db'
import {
  AI_DJ_LANGUAGES,
  AI_DJ_SEGMENT_KINDS,
  AiDjPromptTemplateListSchema,
  AiDjPromptTemplateParamsSchema,
  AiDjSegmentListQuerySchema,
  AiDjSegmentListSchema,
  AiDjSegmentViewSchema,
  AiDjSettingsSchema,
  DEFAULT_AI_DJ_TEMPLATES,
  DEFAULT_AI_DJ_TONE,
  IdParamSchema,
  PatchAiDjSettingsSchema,
  PutAiDjPromptTemplateSchema,
  ReviewAiDjSegmentSchema,
  openApiBody,
  openApiResponse,
  parseRouteParams,
  openApiNoContentResponse,
} from '@tahti/shared'
import { requireBoard } from '../../plugins/auth.js'
import { presignedGetUrl } from '../../lib/minio.js'
import { auditLog } from '../../lib/audit.js'

const PREVIEW_TTL_SEC = 900

function backendConfigured(): boolean {
  return (process.env.AI_DJ_LOCALAI_HOSTS ?? '').trim() !== ''
}

async function settingsView(prisma: PrismaClient) {
  const [row, stations] = await Promise.all([
    prisma.aiDjSettings.findUnique({ where: { id: 'global' } }),
    prisma.channel.findMany({
      where: { slug: { in: [...AI_DJ_PLATFORM_STATION_SLUGS] } },
      select: { slug: true, user: { select: { displayName: true, username: true } } },
    }),
  ])
  return {
    enabled: row?.enabled ?? false,
    chattiness: row?.chattiness ?? 1,
    stationSlugs: row?.stationSlugs ?? ['tahti-radio'],
    languages: (row?.languages ?? ['en']) as ('en' | 'fi')[],
    requireReview: row?.requireReview ?? true,
    requestsOpen: row?.requestsOpen ?? false,
    availableStations: stations.map((s) => ({
      slug: s.slug,
      name: s.user.displayName?.trim() || s.user.username,
    })),
    backendConfigured: backendConfigured(),
    updatedAt: row?.updatedAt ?? null,
  }
}

const SEGMENT_SELECT = {
  id: true,
  channelId: true,
  kind: true,
  language: true,
  text: true,
  facts: true,
  status: true,
  rejectReason: true,
  targetSoundId: true,
  renderStatus: true,
  audioKey: true,
  durationSec: true,
  expiresAt: true,
  createdAt: true,
  reviewedAt: true,
} as const

type SegmentRow = Prisma.AiDjSegmentGetPayload<{ select: typeof SEGMENT_SELECT }>

async function segmentViews(prisma: PrismaClient, rows: SegmentRow[]) {
  const channelIds = [...new Set(rows.map((r) => r.channelId))]
  const soundIds = [...new Set(rows.map((r) => r.targetSoundId).filter((id): id is string => !!id))]
  const [channels, sounds] = await Promise.all([
    prisma.channel.findMany({
      where: { id: { in: channelIds } },
      select: { id: true, slug: true },
    }),
    soundIds.length
      ? prisma.sound.findMany({
          where: { id: { in: soundIds } },
          select: { id: true, title: true },
        })
      : [],
  ])
  const slugById = new Map(channels.map((c) => [c.id, c.slug]))
  const titleById = new Map(sounds.map((s) => [s.id, s.title]))
  return Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      channelSlug: slugById.get(r.channelId) ?? null,
      kind: r.kind,
      language: r.language as 'en' | 'fi',
      text: r.text,
      facts: (r.facts ?? {}) as Record<string, unknown>,
      status: r.status,
      rejectReason: r.rejectReason,
      targetSoundTitle: r.targetSoundId ? (titleById.get(r.targetSoundId) ?? null) : null,
      renderStatus: r.renderStatus,
      audioUrl: r.audioKey ? await presignedGetUrl(r.audioKey, PREVIEW_TTL_SEC) : null,
      durationSec: r.durationSec,
      expiresAt: r.expiresAt,
      createdAt: r.createdAt,
      reviewedAt: r.reviewedAt,
    })),
  )
}

const adminAiDjRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/admin/ai-dj/settings',
    {
      preHandler: requireBoard,
      schema: { tags: ['admin'], response: openApiResponse(AiDjSettingsSchema, 'AiDjSettings') },
    },
    async (_request, reply) => reply.send(await settingsView(fastify.prisma)),
  )

  fastify.patch(
    '/api/admin/ai-dj/settings',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        body: openApiBody(PatchAiDjSettingsSchema, 'PatchAiDjSettings'),
        response: openApiResponse(AiDjSettingsSchema, 'AiDjSettings'),
      },
    },
    async (request, reply) => {
      const parsed = PatchAiDjSettingsSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: parsed.error.issues[0]?.message ?? 'Invalid request' })
      }
      const data = parsed.data
      if (data.stationSlugs) {
        const unknown = data.stationSlugs.filter(
          (s) => !(AI_DJ_PLATFORM_STATION_SLUGS as readonly string[]).includes(s),
        )
        if (unknown.length) {
          return reply.status(400).send({
            error: `The AI DJ only runs on Tahti's own stations, not ${unknown.join(', ')}`,
          })
        }
      }
      await fastify.prisma.aiDjSettings.upsert({
        where: { id: 'global' },
        create: { id: 'global', ...data },
        update: data,
      })
      await auditLog(fastify.prisma, {
        action: 'AI_DJ_SETTINGS_UPDATE',
        actorId: request.sessionUser!.id,
        meta: data,
      })
      return reply.send(await settingsView(fastify.prisma))
    },
  )

  fastify.get(
    '/api/admin/ai-dj/segments',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        response: openApiResponse(AiDjSegmentListSchema, 'AiDjSegmentList'),
      },
    },
    async (request, reply) => {
      const parsed = AiDjSegmentListQuerySchema.safeParse(request.query)
      if (!parsed.success) return reply.status(400).send({ error: 'Invalid query' })
      const { status, limit } = parsed.data
      const [rows, grouped] = await Promise.all([
        fastify.prisma.aiDjSegment.findMany({
          where: status ? { status } : {},
          orderBy: { createdAt: 'desc' },
          take: limit,
          select: SEGMENT_SELECT,
        }),
        fastify.prisma.aiDjSegment.groupBy({ by: ['status'], _count: { _all: true } }),
      ])
      const counts = { PENDING_REVIEW: 0, APPROVED: 0, REJECTED: 0, FAILED: 0 }
      for (const g of grouped) counts[g.status] = g._count._all
      return reply.send({ segments: await segmentViews(fastify.prisma, rows), counts })
    },
  )

  fastify.post(
    '/api/admin/ai-dj/segments/:id/review',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        body: openApiBody(ReviewAiDjSegmentSchema, 'ReviewAiDjSegment'),
        response: openApiResponse(AiDjSegmentViewSchema, 'AiDjSegment'),
      },
    },
    async (request, reply) => {
      const params = parseRouteParams(IdParamSchema, request.params)
      if (!params) return reply.status(400).send({ error: 'Invalid path parameters' })
      const parsed = ReviewAiDjSegmentSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: parsed.error.issues[0]?.message ?? 'Invalid request' })
      }
      const existing = await fastify.prisma.aiDjSegment.findUnique({
        where: { id: params.id },
        select: { status: true, requestId: true },
      })
      if (!existing) return reply.status(404).send({ error: 'Segment not found' })
      if (existing.status === 'FAILED' && parsed.data.decision === 'approve') {
        return reply
          .status(409)
          .send({ error: 'This segment failed its checks and can only be rejected' })
      }
      const approve = parsed.data.decision === 'approve'
      const row = await fastify.prisma.aiDjSegment.update({
        where: { id: params.id },
        data: {
          status: approve ? 'APPROVED' : 'REJECTED',
          rejectReason: approve ? null : (parsed.data.reason ?? null),
          reviewedById: request.sessionUser!.id,
          reviewedAt: new Date(),
        },
        select: SEGMENT_SELECT,
      })
      if (!approve && existing.requestId) {
        await fastify.prisma.songRequest.update({
          where: { id: existing.requestId },
          data: { status: 'DECLINED' },
        })
      }
      await auditLog(fastify.prisma, {
        action: 'AI_DJ_SEGMENT_REVIEW',
        actorId: request.sessionUser!.id,
        targetId: params.id,
        meta: { decision: parsed.data.decision },
      })
      const [view] = await segmentViews(fastify.prisma, [row])
      return reply.send(view)
    },
  )

  fastify.get(
    '/api/admin/ai-dj/templates',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        response: openApiResponse(AiDjPromptTemplateListSchema, 'AiDjPromptTemplateList'),
      },
    },
    async (_request, reply) => {
      const rows = await fastify.prisma.aiDjPromptTemplate.findMany()
      const byKey = new Map(rows.map((r) => [`${r.kind}:${r.language}`, r]))
      const templates = AI_DJ_SEGMENT_KINDS.flatMap((kind) =>
        AI_DJ_LANGUAGES.map((language) => {
          const row = byKey.get(`${kind}:${language}`)
          return {
            kind,
            language,
            body: row?.body ?? DEFAULT_AI_DJ_TEMPLATES[kind][language],
            tone: row?.tone?.trim() || DEFAULT_AI_DJ_TONE[language],
            isDefault: !row,
            updatedAt: row?.updatedAt ?? null,
          }
        }),
      )
      return reply.send({ templates })
    },
  )

  fastify.put(
    '/api/admin/ai-dj/templates/:kind/:language',
    {
      preHandler: requireBoard,
      schema: {
        response: openApiNoContentResponse(),
        tags: ['admin'],
        body: openApiBody(PutAiDjPromptTemplateSchema, 'PutAiDjPromptTemplate'),
      },
    },
    async (request, reply) => {
      const params = parseRouteParams(AiDjPromptTemplateParamsSchema, request.params)
      if (!params) return reply.status(400).send({ error: 'Invalid path parameters' })
      const parsed = PutAiDjPromptTemplateSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: parsed.error.issues[0]?.message ?? 'Invalid request' })
      }
      const data = {
        body: parsed.data.body,
        tone: parsed.data.tone ?? null,
        updatedById: request.sessionUser!.id,
      }
      await fastify.prisma.aiDjPromptTemplate.upsert({
        where: { kind_language: params },
        create: { ...params, ...data },
        update: data,
      })
      await auditLog(fastify.prisma, {
        action: 'AI_DJ_TEMPLATE_UPDATE',
        actorId: request.sessionUser!.id,
        meta: { ...params, reset: false },
      })
      return reply.status(204).send()
    },
  )

  fastify.delete(
    '/api/admin/ai-dj/templates/:kind/:language',
    { preHandler: requireBoard, schema: { response: openApiNoContentResponse(), tags: ['admin'] } },
    async (request, reply) => {
      const params = parseRouteParams(AiDjPromptTemplateParamsSchema, request.params)
      if (!params) return reply.status(400).send({ error: 'Invalid path parameters' })
      await fastify.prisma.aiDjPromptTemplate.deleteMany({ where: params })
      await auditLog(fastify.prisma, {
        action: 'AI_DJ_TEMPLATE_UPDATE',
        actorId: request.sessionUser!.id,
        meta: { ...params, reset: true },
      })
      return reply.status(204).send()
    },
  )
}

export default adminAiDjRoutes
