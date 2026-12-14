// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'
import type { FastifyPluginAsync } from 'fastify'
import {
  openApiBody,
  openApiResponse,
  OkResponseSchema,
  AdminNewsPostListSchema,
  openApiResponses,
  AdminNewsPostSchema,
} from '@tahti/shared'
import { requireBoard } from '../../plugins/auth.js'

// Blank clears the field; anything else must be an http(s) URL.
const optionalHttpUrl = z
  .string()
  .trim()
  .max(2000)
  .nullable()
  .optional()
  .refine((v) => !v || /^https?:\/\//i.test(v), { message: 'Must be an http(s) URL' })
  .transform((v) => (v === undefined ? undefined : v || null))

const optionalLinkLabel = z
  .string()
  .trim()
  .max(60)
  .nullable()
  .optional()
  .transform((v) => (v === undefined ? undefined : v || null))

const CreateNewsPostSchema = z.object({
  headline: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(1).max(500),
  imageUrl: optionalHttpUrl,
  linkUrl: optionalHttpUrl,
  linkLabel: optionalLinkLabel,
  publish: z.boolean().optional(),
})

const UpdateNewsPostSchema = z.object({
  headline: z.string().trim().min(1).max(200).optional(),
  summary: z.string().trim().min(1).max(500).optional(),
  imageUrl: optionalHttpUrl,
  linkUrl: optionalHttpUrl,
  linkLabel: optionalLinkLabel,
  publish: z.boolean().optional(),
})

// Board-only management of the homepage news feed. Every post always carries
// a byline — authorName is captured from the writer's own displayName at
// creation time, never editable, so it stays an honest record of who wrote it
// even if the post text is later revised by someone else.
const adminNewsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/admin/news',
    {
      preHandler: requireBoard,
      schema: {
        response: openApiResponse(AdminNewsPostListSchema, 'AdminNewsPostList'),
        tags: ['admin'],
      },
    },
    async (_request, reply) => {
      const posts = await fastify.prisma.newsPost.findMany({
        orderBy: { createdAt: 'desc' },
      })
      return reply.send(posts)
    },
  )

  fastify.post(
    '/api/admin/news',
    {
      preHandler: requireBoard,
      schema: {
        response: openApiResponses([
          { status: 201, schema: AdminNewsPostSchema, name: 'AdminNewsPost' },
        ]),
        tags: ['admin'],
        body: openApiBody(CreateNewsPostSchema, 'CreateNewsPost'),
      },
    },
    async (request, reply) => {
      const parsed = CreateNewsPostSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }
      const user = request.sessionUser!

      const post = await fastify.prisma.newsPost.create({
        data: {
          headline: parsed.data.headline,
          summary: parsed.data.summary,
          imageUrl: parsed.data.imageUrl ?? null,
          linkUrl: parsed.data.linkUrl ?? null,
          linkLabel: parsed.data.linkLabel ?? null,
          authorId: user.id,
          authorName: user.displayName,
          publishedAt: parsed.data.publish ? new Date() : null,
        },
      })
      return reply.status(201).send(post)
    },
  )

  fastify.patch(
    '/api/admin/news/:id',
    {
      preHandler: requireBoard,
      schema: {
        response: openApiResponse(AdminNewsPostSchema, 'AdminNewsPost'),
        tags: ['admin'],
        body: openApiBody(UpdateNewsPostSchema, 'UpdateNewsPost'),
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      const parsed = UpdateNewsPostSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }

      const existing = await fastify.prisma.newsPost.findUnique({ where: { id } })
      if (!existing) return reply.status(404).send({ error: 'Not found' })

      const { publish, ...rest } = parsed.data
      const post = await fastify.prisma.newsPost.update({
        where: { id },
        data: {
          ...rest,
          ...(publish === true && !existing.publishedAt ? { publishedAt: new Date() } : {}),
          ...(publish === false ? { publishedAt: null } : {}),
        },
      })
      return reply.send(post)
    },
  )

  fastify.delete(
    '/api/admin/news/:id',
    {
      preHandler: requireBoard,
      schema: { response: openApiResponse(OkResponseSchema, 'Ok'), tags: ['admin'] },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      const existing = await fastify.prisma.newsPost.findUnique({ where: { id } })
      if (!existing) return reply.status(404).send({ error: 'Not found' })

      await fastify.prisma.newsPost.delete({ where: { id } })
      return reply.send({ ok: true as const })
    },
  )
}

export default adminNewsRoutes
