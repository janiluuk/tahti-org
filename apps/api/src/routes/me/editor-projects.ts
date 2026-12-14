// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import type { Prisma } from '@tahti/db'
import {
  EditorProjectCreateSchema,
  EditorProjectDetailSchema,
  EditorProjectListSchema,
  EditorProjectRowSchema,
  EditorProjectUpdateSchema,
  IdParamSchema,
  openApiResponse,
  parseRouteParams,
  openApiNoContentResponse,
  openApiBody,
} from '@tahti/shared'
import { requireAuth } from '../../plugins/auth.js'
import { resolveSoundEditorSource } from '../../lib/sound-editor-source.js'
import { presignedGetUrl } from '../../lib/minio.js'
import { handlerValidatedBody } from '../../lib/handler-validated-body.js'

const EMPTY_TIMELINE = { tracks: [] as unknown[] }

const meEditorProjectRoutes: FastifyPluginAsync = async (fastify) => {
  async function ownedProject(userId: string, projectId: string) {
    return fastify.prisma.editorProject.findFirst({
      where: { id: projectId, userId },
    })
  }

  async function ownedSound(userId: string, itemId: string) {
    return fastify.prisma.sound.findFirst({
      where: { id: itemId, channel: { userId }, status: 'READY' },
      select: { id: true, title: true },
    })
  }

  fastify.get(
    '/api/me/editor/projects',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['channel'],
        description: 'M21 v1: list multitrack editor projects',
        response: openApiResponse(EditorProjectListSchema, 'EditorProjectList'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const rows = await fastify.prisma.editorProject.findMany({
        where: { userId: user.id },
        orderBy: { updatedAt: 'desc' },
        select: { id: true, title: true, soundId: true, updatedAt: true },
      })
      return reply.send(
        rows.map((row) => ({
          ...row,
          updatedAt: row.updatedAt.toISOString(),
        })),
      )
    },
  )

  fastify.post(
    '/api/me/editor/projects',
    {
      ...handlerValidatedBody,
      preHandler: requireAuth,
      schema: {
        body: openApiBody(EditorProjectCreateSchema, 'EditorProjectCreate'),
        tags: ['channel'],
        description: 'M21 v1: create editor project (optionally seed from sound item)',
        response: openApiResponse(EditorProjectRowSchema, 'EditorProjectRow'),
      },
    },
    async (request, reply) => {
      const parsed = EditorProjectCreateSchema.safeParse(request.body ?? {})
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message ?? 'Invalid request body',
        })
      }

      const user = request.sessionUser!
      const { soundId } = parsed.data
      let title = parsed.data.title?.trim()
      let timeline: Record<string, unknown> = { ...EMPTY_TIMELINE }

      if (soundId) {
        const item = await ownedSound(user.id, soundId)
        if (!item) return reply.status(404).send({ error: 'Sound item not found' })
        title = title ?? `${item.title} — edit`
        timeline = {
          tracks: [],
          seedSoundId: soundId,
        }
      }

      if (!title) title = 'Untitled session'

      const project = await fastify.prisma.editorProject.create({
        data: {
          userId: user.id,
          title,
          soundId: soundId ?? null,
          timeline: timeline as Prisma.InputJsonValue,
        },
        select: { id: true, title: true, soundId: true, updatedAt: true },
      })

      return reply.status(201).send({
        ...project,
        updatedAt: project.updatedAt.toISOString(),
      })
    },
  )

  fastify.get(
    '/api/me/editor/projects/:id',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['channel'],
        description: 'M21 v1: load editor project with resolved audio sources',
        response: openApiResponse(EditorProjectDetailSchema, 'EditorProjectDetail'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id } = routeParams

      const project = await ownedProject(user.id, id)
      if (!project) return reply.status(404).send({ error: 'Editor project not found' })

      const timeline = project.timeline as Record<string, unknown>
      const soundIds = new Set<string>()
      if (project.soundId) soundIds.add(project.soundId)
      const seedId = timeline.seedSoundId
      if (typeof seedId === 'string') soundIds.add(seedId)

      type EditorProjectSource = {
        soundId: string
        title: string
        url: string
        durationSec: number | null
      }

      const resolvedSources = await Promise.all(
        Array.from(soundIds).map(async (soundId): Promise<EditorProjectSource | null> => {
          const [item, source] = await Promise.all([
            ownedSound(user.id, soundId),
            resolveSoundEditorSource(fastify.prisma, soundId),
          ])
          if (!item || !source) return null
          const url = await presignedGetUrl(source.sourceKey, 3600)
          return { soundId, title: item.title, url, durationSec: source.durationSec }
        }),
      )
      const sources = resolvedSources.filter((s): s is EditorProjectSource => s !== null)

      return reply.send({
        id: project.id,
        title: project.title,
        soundId: project.soundId,
        timeline,
        sources,
        updatedAt: project.updatedAt.toISOString(),
      })
    },
  )

  fastify.patch(
    '/api/me/editor/projects/:id',
    {
      ...handlerValidatedBody,
      preHandler: requireAuth,
      schema: {
        body: openApiBody(EditorProjectUpdateSchema, 'EditorProjectUpdate'),
        tags: ['channel'],
        description: 'M21 v1: autosave editor project timeline',
        response: openApiResponse(EditorProjectRowSchema, 'EditorProjectRow'),
      },
    },
    async (request, reply) => {
      const parsed = EditorProjectUpdateSchema.safeParse(request.body ?? {})
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message ?? 'Invalid request body',
        })
      }

      const user = request.sessionUser!
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id } = routeParams

      const existing = await ownedProject(user.id, id)
      if (!existing) return reply.status(404).send({ error: 'Editor project not found' })

      const project = await fastify.prisma.editorProject.update({
        where: { id },
        data: {
          ...(parsed.data.title != null ? { title: parsed.data.title } : {}),
          ...(parsed.data.timeline != null
            ? { timeline: parsed.data.timeline as Prisma.InputJsonValue }
            : {}),
        },
        select: { id: true, title: true, soundId: true, updatedAt: true },
      })

      return reply.send({
        ...project,
        updatedAt: project.updatedAt.toISOString(),
      })
    },
  )

  fastify.delete(
    '/api/me/editor/projects/:id',
    { preHandler: requireAuth, schema: { response: openApiNoContentResponse() } },
    async (request, reply) => {
      const user = request.sessionUser!
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id } = routeParams

      const existing = await ownedProject(user.id, id)
      if (!existing) return reply.status(404).send({ error: 'Editor project not found' })

      await fastify.prisma.editorProject.delete({ where: { id } })
      return reply.status(204).send()
    },
  )
}

export default meEditorProjectRoutes
