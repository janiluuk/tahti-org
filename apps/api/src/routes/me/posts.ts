// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { nanoid } from 'nanoid'
import { notifyFollowersOfNewPost } from '@tahti/db'
import {
  ArtistPostImageCompleteSchema,
  ArtistPostImagePrepareResponseSchema,
  ArtistPostImagePrepareSchema,
  ArtistPostListSchema,
  ArtistPostSchema,
  CreateArtistPostSchema,
  IdParamSchema,
  UpdateArtistPostSchema,
  openApiBody,
  openApiResponse,
  openApiResponses,
  parseRouteParams,
  type ArtistPostCategory,
  openApiNoContentResponse,
} from '@tahti/shared'
import { requireAuth } from '../../plugins/auth.js'
import { presignedPutUrl } from '../../lib/minio.js'
import { publicMediaUrl } from '../../lib/public-media-url.js'
import { processStoredImage } from '../../lib/image-renditions.js'

const PRESIGN_TTL_SEC = 900
const MAX_IMAGES = 10

function serialize(post: {
  id: string
  title: string | null
  body: string
  images: string[]
  linkUrl: string | null
  linkLabel: string | null
  category: ArtistPostCategory
  publishAt: Date
  createdAt: Date
}) {
  return {
    ...post,
    publishAt: post.publishAt.toISOString(),
    createdAt: post.createdAt.toISOString(),
  }
}

const mePostRoutes: FastifyPluginAsync = async (fastify) => {
  async function ownedPost(userId: string, postId: string) {
    return fastify.prisma.artistPost.findFirst({ where: { id: postId, userId } })
  }

  // GET /api/me/posts — all of the artist's own posts, newest first
  fastify.get(
    '/api/me/posts',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['channel'],
        response: openApiResponse(ArtistPostListSchema, 'ArtistPostList'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const posts = await fastify.prisma.artistPost.findMany({
        where: { userId: user.id },
        orderBy: { publishAt: 'desc' },
      })
      return reply.send(posts.map(serialize))
    },
  )

  // POST /api/me/posts — create a post (images attached afterward via /images/prepare+complete)
  fastify.post(
    '/api/me/posts',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['channel'],
        body: openApiBody(CreateArtistPostSchema, 'CreateArtistPost'),
        response: openApiResponses([{ status: 201, schema: ArtistPostSchema, name: 'ArtistPost' }]),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const parsed = CreateArtistPostSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: parsed.error.issues[0]?.message ?? 'Invalid request body' })
      }
      const body = parsed.data
      const publishAt = body.publishAt ? new Date(body.publishAt) : new Date()
      const isImmediate = publishAt.getTime() <= Date.now()

      const post = await fastify.prisma.artistPost.create({
        data: {
          userId: user.id,
          title: body.title?.trim() || null,
          body: body.body,
          linkUrl: body.linkUrl?.trim() || null,
          linkLabel: body.linkLabel?.trim() || null,
          ...(body.category ? { category: body.category } : {}),
          publishAt,
          ...(isImmediate ? { notifiedAt: new Date() } : {}),
        },
      })

      if (isImmediate) {
        await notifyFollowersOfNewPost(
          fastify.prisma,
          { id: user.id, username: user.username, displayName: user.displayName },
          post,
        )
      }

      return reply.status(201).send(serialize(post))
    },
  )

  // PATCH /api/me/posts/:id — edit text/link, or reschedule/republish by changing publishAt
  fastify.patch(
    '/api/me/posts/:id',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['channel'],
        body: openApiBody(UpdateArtistPostSchema, 'UpdateArtistPost'),
        response: openApiResponse(ArtistPostSchema, 'ArtistPost'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const post = await ownedPost(user.id, routeParams.id)
      if (!post) return reply.status(404).send({ error: 'Post not found' })

      const parsed = UpdateArtistPostSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: parsed.error.issues[0]?.message ?? 'Invalid request body' })
      }
      const body = parsed.data

      const updated = await fastify.prisma.artistPost.update({
        where: { id: post.id },
        data: {
          ...(body.title !== undefined ? { title: body.title?.trim() || null } : {}),
          ...(body.body !== undefined ? { body: body.body } : {}),
          ...(body.linkUrl !== undefined ? { linkUrl: body.linkUrl?.trim() || null } : {}),
          ...(body.linkLabel !== undefined ? { linkLabel: body.linkLabel?.trim() || null } : {}),
          ...(body.category !== undefined ? { category: body.category } : {}),
          ...(body.publishAt !== undefined ? { publishAt: new Date(body.publishAt) } : {}),
        },
      })

      return reply.send(serialize(updated))
    },
  )

  // DELETE /api/me/posts/:id
  fastify.delete(
    '/api/me/posts/:id',
    {
      preHandler: requireAuth,
      schema: { response: openApiNoContentResponse(), tags: ['channel'] },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })

      const post = await ownedPost(user.id, routeParams.id)
      if (!post) return reply.status(404).send({ error: 'Post not found' })

      await fastify.prisma.artistPost.delete({ where: { id: post.id } })
      return reply.status(204).send()
    },
  )

  // POST /api/me/posts/:id/images/prepare — presigned URL for one image
  fastify.post(
    '/api/me/posts/:id/images/prepare',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['channel'],
        body: openApiBody(ArtistPostImagePrepareSchema, 'ArtistPostImagePrepareBody'),
        response: openApiResponse(
          ArtistPostImagePrepareResponseSchema,
          'ArtistPostImagePrepareResponse',
        ),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const post = await ownedPost(user.id, routeParams.id)
      if (!post) return reply.status(404).send({ error: 'Post not found' })
      if (post.images.length >= MAX_IMAGES) {
        return reply.status(400).send({ error: `Maximum ${MAX_IMAGES} images per post` })
      }

      const parsed = ArtistPostImagePrepareSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: parsed.error.issues[0]?.message ?? 'Invalid request body' })
      }
      const ext =
        parsed.data.contentType === 'image/png'
          ? 'png'
          : parsed.data.contentType === 'image/webp'
            ? 'webp'
            : 'jpg'
      const uploadKey = `posts/${user.username}/${post.id}/image-${nanoid(8)}.${ext}`
      const uploadUrl = await presignedPutUrl(uploadKey, parsed.data.contentType, PRESIGN_TTL_SEC)
      const expiresAt = new Date(Date.now() + PRESIGN_TTL_SEC * 1000).toISOString()

      return reply.send({ uploadKey, uploadUrl, expiresAt })
    },
  )

  // POST /api/me/posts/:id/images/complete — append the uploaded image to the post
  fastify.post(
    '/api/me/posts/:id/images/complete',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['channel'],
        body: openApiBody(ArtistPostImageCompleteSchema, 'ArtistPostImageComplete'),
        response: openApiResponse(ArtistPostSchema, 'ArtistPost'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const post = await ownedPost(user.id, routeParams.id)
      if (!post) return reply.status(404).send({ error: 'Post not found' })

      const parsed = ArtistPostImageCompleteSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: parsed.error.issues[0]?.message ?? 'Invalid request body' })
      }
      const prefix = `posts/${user.username}/${post.id}/`
      if (!parsed.data.uploadKey.startsWith(prefix)) {
        return reply.status(403).send({ error: 'Upload does not belong to this post' })
      }

      const image = await processStoredImage(parsed.data.uploadKey, request.log)
      if (!image.ok) return reply.status(image.status).send({ error: image.error })

      const url = publicMediaUrl(parsed.data.uploadKey)
      if (!url) return reply.status(500).send({ error: 'Failed to resolve image URL' })
      const updated = await fastify.prisma.artistPost.update({
        where: { id: post.id },
        data: { images: { push: url } },
      })

      return reply.send(serialize(updated))
    },
  )
}

export default mePostRoutes
