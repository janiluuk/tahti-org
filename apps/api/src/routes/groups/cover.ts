// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { nanoid } from 'nanoid'
import {
  ImageFromUrlSchema,
  ImageUploadCompleteResponseSchema,
  ImageUploadCompleteSchema,
  ImageUploadPrepareResponseSchema,
  ImageUploadPrepareSchema,
  SlugParamSchema,
  openApiBody,
  openApiResponse,
  parseRouteParams,
} from '@tahti/shared'
import { requireAuth } from '../../plugins/auth.js'
import { presignedGetUrl, presignedPutUrl } from '../../lib/minio.js'
import { extFromMime, fetchImageFromUrl } from '../../lib/fetch-image-url.js'
import { refreshCollectionCoverPalette } from '../../lib/collection-palette.js'
import { processStoredImage, storeFetchedImage } from '../../lib/image-renditions.js'
import { canManageGroup, loadGroupForUser } from './helpers.js'

const COVER_PRESIGN_SEC = 3600
const PRESIGN_TTL_SEC = 900

const groupCoverRoutes: FastifyPluginAsync = async (fastify) => {
  async function managedGroup(userId: string, slug: string) {
    const loaded = await loadGroupForUser(fastify, slug, userId)
    if (!loaded?.role || !canManageGroup(loaded.role)) return null
    return loaded.group
  }

  async function applyCover(groupId: string, collectionId: string, uploadKey: string) {
    await fastify.prisma.$transaction([
      fastify.prisma.artistGroup.update({
        where: { id: groupId },
        data: { coverKey: uploadKey, coverUrl: null },
      }),
      fastify.prisma.collection.update({
        where: { id: collectionId },
        data: { coverKey: uploadKey, coverUrl: null },
      }),
    ])
    const url = await presignedGetUrl(uploadKey, COVER_PRESIGN_SEC)
    refreshCollectionCoverPalette(fastify.prisma, collectionId, url)
    return url
  }

  fastify.post(
    '/api/me/groups/:slug/cover/prepare',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['groups'],
        body: openApiBody(ImageUploadPrepareSchema, 'GroupCoverPrepare'),
        response: openApiResponse(ImageUploadPrepareResponseSchema, 'GroupCoverPrepareResponse'),
      },
    },
    async (request, reply) => {
      const parsed = ImageUploadPrepareSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const group = await managedGroup(request.sessionUser!.id, routeParams.slug)
      if (!group) return reply.status(404).send({ error: 'Group not found' })

      const owner = await fastify.prisma.user.findUnique({
        where: { id: group.collection.userId },
        select: { username: true },
      })
      if (!owner) return reply.status(404).send({ error: 'Group not found' })

      const ext = parsed.data.filename.includes('.') ? parsed.data.filename.split('.').pop() : 'jpg'
      const uploadKey = `collections/${owner.username}/${group.collection.slug}/cover-${nanoid(8)}.${ext}`
      const uploadUrl = await presignedPutUrl(uploadKey, parsed.data.contentType, PRESIGN_TTL_SEC)
      const expiresAt = new Date(Date.now() + PRESIGN_TTL_SEC * 1000).toISOString()
      return reply.send({ uploadKey, uploadUrl, expiresAt })
    },
  )

  fastify.post(
    '/api/me/groups/:slug/cover/complete',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['groups'],
        body: openApiBody(ImageUploadCompleteSchema, 'GroupCoverComplete'),
        response: openApiResponse(ImageUploadCompleteResponseSchema, 'GroupCoverCompleteResponse'),
      },
    },
    async (request, reply) => {
      const parsed = ImageUploadCompleteSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const group = await managedGroup(request.sessionUser!.id, routeParams.slug)
      if (!group) return reply.status(404).send({ error: 'Group not found' })

      const owner = await fastify.prisma.user.findUnique({
        where: { id: group.collection.userId },
        select: { username: true },
      })
      if (!owner) return reply.status(404).send({ error: 'Group not found' })

      const prefix = `collections/${owner.username}/${group.collection.slug}/`
      if (!parsed.data.uploadKey.startsWith(prefix)) {
        return reply.status(403).send({ error: 'Upload does not belong to this group' })
      }

      const image = await processStoredImage(parsed.data.uploadKey, request.log)
      if (!image.ok) return reply.status(image.status).send({ error: image.error })

      const url = await applyCover(group.id, group.collectionId, parsed.data.uploadKey)
      return reply.send({ url })
    },
  )

  fastify.post(
    '/api/me/groups/:slug/cover/from-url',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['groups'],
        body: openApiBody(ImageFromUrlSchema, 'GroupCoverFromUrl'),
        response: openApiResponse(ImageUploadCompleteResponseSchema, 'GroupCoverFromUrlResponse'),
      },
    },
    async (request, reply) => {
      const parsed = ImageFromUrlSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const group = await managedGroup(request.sessionUser!.id, routeParams.slug)
      if (!group) return reply.status(404).send({ error: 'Group not found' })

      const owner = await fastify.prisma.user.findUnique({
        where: { id: group.collection.userId },
        select: { username: true },
      })
      if (!owner) return reply.status(404).send({ error: 'Group not found' })

      const fetched = await fetchImageFromUrl(parsed.data.sourceUrl)
      if (!fetched.ok) return reply.status(422).send({ error: fetched.error })

      const uploadKey = `collections/${owner.username}/${group.collection.slug}/cover-${nanoid(8)}.${extFromMime(fetched.contentType)}`
      const stored = await storeFetchedImage(
        uploadKey,
        fetched.bytes,
        fetched.contentType,
        request.log,
      )
      if (!stored.ok) return reply.status(422).send({ error: stored.error })

      const url = await applyCover(group.id, group.collectionId, uploadKey)
      return reply.send({ url })
    },
  )
}

export default groupCoverRoutes
