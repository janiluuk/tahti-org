// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import type { PrismaClient } from '@tahti/db'
import {
  AdminRadioShowBodySchema,
  AdminRadioShowListSchema,
  TAHTI_RADIO_SLUG,
  openApiBody,
  openApiResponse,
  type AdminRadioShowBody,
  OkResponseSchema,
  openApiResponses,
  OkIdResponseSchema,
} from '@tahti/shared'
import { requireBoard } from '../../plugins/auth.js'
import { getCuratedChannelIdBySlug } from '../../lib/curated-rotation-admin.js'
import { handlerValidatedBody } from '../../lib/handler-validated-body.js'
import { trackArtistName } from '../../lib/safe-names.js'

const showSelect = {
  id: true,
  name: true,
  description: true,
  coverUrl: true,
  soundIds: true,
  genres: true,
  tags: true,
  bpmMin: true,
  bpmMax: true,
  slots: {
    orderBy: [{ dayOfWeek: 'asc' as const }, { startMinute: 'asc' as const }],
    select: { dayOfWeek: true, startMinute: true, durationMinutes: true },
  },
}

async function listShows(prisma: PrismaClient, channelId: string) {
  const themes = await prisma.radioShowTheme.findMany({
    where: { channelId },
    orderBy: { createdAt: 'asc' },
    select: showSelect,
  })
  const ids = [...new Set(themes.flatMap((theme) => theme.soundIds))]
  const sounds = ids.length
    ? await prisma.sound.findMany({
        where: { id: { in: ids } },
        select: {
          id: true,
          title: true,
          artistName: true,
          channel: { select: { user: { select: { displayName: true, username: true } } } },
        },
      })
    : []
  const byId = new Map(sounds.map((sound) => [sound.id, sound]))
  return themes.map((theme) => ({
    ...theme,
    tracks: theme.soundIds.flatMap((id) => {
      const sound = byId.get(id)
      return sound ? [{ id: sound.id, title: sound.title, artistName: trackArtistName(sound) }] : []
    }),
  }))
}

function overlaps(slots: AdminRadioShowBody['slots']): boolean {
  const week = 7 * 24 * 60
  const spans = slots.map((slot) => {
    const start = slot.dayOfWeek * 1440 + slot.startMinute
    return [start, start + slot.durationMinutes] as const
  })
  return spans.some(([a0, a1], i) =>
    spans.some(([b0, b1], j) => {
      if (i >= j) return false
      for (const shift of [-week, 0, week]) {
        if (a0 < b1 + shift && b0 + shift < a1) return true
      }
      return false
    }),
  )
}

async function slotsClash(
  prisma: PrismaClient,
  channelId: string,
  slots: AdminRadioShowBody['slots'],
  exceptId?: string,
): Promise<boolean> {
  const others = await prisma.radioShowSlot.findMany({
    where: { theme: { channelId, ...(exceptId ? { id: { not: exceptId } } : {}) } },
    select: { dayOfWeek: true, startMinute: true, durationMinutes: true },
  })
  return overlaps([...others, ...slots])
}

const adminTahtiRadioShowsRoutes: FastifyPluginAsync = async (fastify) => {
  const channelOr404 = async () => getCuratedChannelIdBySlug(fastify.prisma, TAHTI_RADIO_SLUG)

  fastify.get(
    '/api/admin/tahti-radio/shows',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        response: openApiResponse(AdminRadioShowListSchema, 'AdminRadioShowList'),
      },
    },
    async (_request, reply) => {
      const channelId = await channelOr404()
      if (!channelId) return reply.send({ shows: [] })
      return reply.send({ shows: await listShows(fastify.prisma, channelId) })
    },
  )

  fastify.post(
    '/api/admin/tahti-radio/shows',
    {
      ...handlerValidatedBody,
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        body: openApiBody(AdminRadioShowBodySchema, 'AdminRadioShowBody'),
        response: openApiResponses([{ status: 201, schema: OkIdResponseSchema, name: 'OkId' }]),
      },
    },
    async (request, reply) => {
      const parsed = AdminRadioShowBodySchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ error: 'Invalid show' })
      const channelId = await channelOr404()
      if (!channelId) return reply.status(404).send({ error: 'Tahti Radio channel not found' })
      const body = parsed.data
      if (await slotsClash(fastify.prisma, channelId, body.slots)) {
        return reply.status(409).send({ error: 'These times overlap another show' })
      }
      const created = await fastify.prisma.radioShowTheme.create({
        data: {
          channelId,
          name: body.name,
          description: body.description ?? null,
          coverUrl: body.coverUrl ?? null,
          soundIds: [...new Set(body.soundIds)],
          genres: [...new Set(body.genres.map((g) => g.toLowerCase()))],
          tags: [...new Set(body.tags.map((t) => t.toLowerCase()))],
          bpmMin: body.bpmMin ?? null,
          bpmMax: body.bpmMax ?? null,
          slots: { create: body.slots },
        },
        select: { id: true },
      })
      return reply.status(201).send({ ok: true as const, id: created.id })
    },
  )

  fastify.put(
    '/api/admin/tahti-radio/shows/:id',
    {
      ...handlerValidatedBody,
      preHandler: requireBoard,
      schema: {
        response: openApiResponse(OkResponseSchema, 'Ok'),
        tags: ['admin'],
        body: openApiBody(AdminRadioShowBodySchema, 'AdminRadioShowBody'),
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      const parsed = AdminRadioShowBodySchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ error: 'Invalid show' })
      const channelId = await channelOr404()
      const existing = channelId
        ? await fastify.prisma.radioShowTheme.findFirst({
            where: { id, channelId },
            select: { id: true },
          })
        : null
      if (!channelId || !existing) return reply.status(404).send({ error: 'Show not found' })
      const body = parsed.data
      if (await slotsClash(fastify.prisma, channelId, body.slots, id)) {
        return reply.status(409).send({ error: 'These times overlap another show' })
      }
      await fastify.prisma.$transaction([
        fastify.prisma.radioShowSlot.deleteMany({ where: { themeId: id } }),
        fastify.prisma.radioShowTheme.update({
          where: { id },
          data: {
            name: body.name,
            description: body.description ?? null,
            coverUrl: body.coverUrl ?? null,
            soundIds: [...new Set(body.soundIds)],
            genres: [...new Set(body.genres.map((g) => g.toLowerCase()))],
            tags: [...new Set(body.tags.map((t) => t.toLowerCase()))],
            bpmMin: body.bpmMin ?? null,
            bpmMax: body.bpmMax ?? null,
            slots: { create: body.slots },
          },
        }),
      ])
      return reply.send({ ok: true as const })
    },
  )

  fastify.delete(
    '/api/admin/tahti-radio/shows/:id',
    {
      preHandler: requireBoard,
      schema: { response: openApiResponse(OkResponseSchema, 'Ok'), tags: ['admin'] },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      const channelId = await channelOr404()
      const { count } = channelId
        ? await fastify.prisma.radioShowTheme.deleteMany({ where: { id, channelId } })
        : { count: 0 }
      if (count === 0) return reply.status(404).send({ error: 'Show not found' })
      return reply.send({ ok: true as const })
    },
  )
}

export default adminTahtiRadioShowsRoutes
