// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { nanoid } from 'nanoid'
import {
  ImageFromUrlSchema,
  ImageUploadCompleteSchema,
  ImageUploadCompleteResponseSchema,
  ImageUploadPrepareSchema,
  ImageUploadPrepareResponseSchema,
  SlugParamSchema,
  openApiBody,
  openApiResponse,
  parseRouteParams,
} from '@tahti/shared'
import { requireAuth } from '../../plugins/auth.js'
import { presignedPutUrl } from '../../lib/minio.js'
import {
  collectionCoverUploadPrefix,
  collectionCoverUploadPrefixes,
  isPubliclyServedCoverKey,
  PUBLIC_COLLECTION_COVER_PREFIX,
  resolveCollectionCoverUrl,
} from '../../lib/collection-cover.js'
import { extFromMime, fetchImageFromUrl } from '../../lib/fetch-image-url.js'
import { refreshCollectionCoverPalette } from '../../lib/collection-palette.js'
import { processStoredImage, storeFetchedImage } from '../../lib/image-renditions.js'

const PRESIGN_TTL_SEC = 900

const collectionCoverRoutes: FastifyPluginAsync = async (fastify) => {
  async function ownedCollection(userId: string, slug: string) {
    return fastify.prisma.collection.findFirst({
      where: { slug, userId },
      select: { id: true, slug: true, isPublic: true, user: { select: { username: true } } },
    })
  }

  fastify.post(
    '/api/me/collections/:slug/cover/prepare',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['releases'],
        body: openApiBody(ImageUploadPrepareSchema, 'ImageUploadPrepare'),
        response: openApiResponse(ImageUploadPrepareResponseSchema, 'CollectionCoverPrepare'),
      },
    },
    async (request, reply) => {
      const parsed = ImageUploadPrepareSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }

      const user = request.sessionUser!
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const col = await ownedCollection(user.id, routeParams.slug)
      if (!col) return reply.status(404).send({ error: 'Collection not found' })

      const ext = parsed.data.filename.includes('.') ? parsed.data.filename.split('.').pop() : 'jpg'
      const uploadKey = `${collectionCoverUploadPrefix(col.user.username, col.slug, col.isPublic)}cover-${nanoid(8)}.${ext}`
      const uploadUrl = await presignedPutUrl(uploadKey, parsed.data.contentType, PRESIGN_TTL_SEC)
      const expiresAt = new Date(Date.now() + PRESIGN_TTL_SEC * 1000).toISOString()

      return reply.send({ uploadKey, uploadUrl, expiresAt })
    },
  )

  fastify.post(
    '/api/me/collections/:slug/cover/complete',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['releases'],
        body: openApiBody(ImageUploadCompleteSchema, 'ImageUploadComplete'),
        response: openApiResponse(ImageUploadCompleteResponseSchema, 'CollectionCoverComplete'),
      },
    },
    async (request, reply) => {
      const parsed = ImageUploadCompleteSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }

      const user = request.sessionUser!
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const col = await ownedCollection(user.id, routeParams.slug)
      if (!col) return reply.status(404).send({ error: 'Collection not found' })

      const owned = collectionCoverUploadPrefixes(col.user.username, col.slug).some((prefix) =>
        parsed.data.uploadKey.startsWith(prefix),
      )
      const publicKey = parsed.data.uploadKey.startsWith(PUBLIC_COLLECTION_COVER_PREFIX)
      if (!owned || (publicKey && !isPubliclyServedCoverKey(parsed.data.uploadKey, col.isPublic))) {
        return reply.status(403).send({ error: 'Upload does not belong to this collection' })
      }

      const image = await processStoredImage(parsed.data.uploadKey, request.log)
      if (!image.ok) return reply.status(image.status).send({ error: image.error })
      await fastify.prisma.collection.update({
        where: { id: col.id },
        data: { coverKey: parsed.data.uploadKey, coverUrl: null },
      })
      await fastify.prisma.artistGroup.updateMany({
        where: { collectionId: col.id },
        data: { coverKey: parsed.data.uploadKey, coverUrl: null },
      })
      const url = await resolveCollectionCoverUrl({
        coverKey: parsed.data.uploadKey,
        coverUrl: null,
        isPublic: col.isPublic,
      }).then((resolved) => resolved!)
      refreshCollectionCoverPalette(fastify.prisma, col.id, url)
      return reply.send({ url })
    },
  )

  fastify.post(
    '/api/me/collections/:slug/cover/from-url',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['releases'],
        body: openApiBody(ImageFromUrlSchema, 'ImageFromUrl'),
        response: openApiResponse(ImageUploadCompleteResponseSchema, 'CollectionCoverFromUrl'),
      },
    },
    async (request, reply) => {
      const parsed = ImageFromUrlSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }

      const user = request.sessionUser!
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const col = await ownedCollection(user.id, routeParams.slug)
      if (!col) return reply.status(404).send({ error: 'Collection not found' })

      const fetched = await fetchImageFromUrl(parsed.data.sourceUrl)
      if (!fetched.ok) return reply.status(422).send({ error: fetched.error })

      const uploadKey = `${collectionCoverUploadPrefix(col.user.username, col.slug, col.isPublic)}cover-${nanoid(8)}.${extFromMime(fetched.contentType)}`
      const stored = await storeFetchedImage(
        uploadKey,
        fetched.bytes,
        fetched.contentType,
        request.log,
      )
      if (!stored.ok) return reply.status(422).send({ error: stored.error })

      await fastify.prisma.collection.update({
        where: { id: col.id },
        data: { coverKey: uploadKey, coverUrl: null },
      })
      await fastify.prisma.artistGroup.updateMany({
        where: { collectionId: col.id },
        data: { coverKey: uploadKey, coverUrl: null },
      })
      const url = await resolveCollectionCoverUrl({
        coverKey: uploadKey,
        coverUrl: null,
        isPublic: col.isPublic,
      }).then((resolved) => resolved!)
      refreshCollectionCoverPalette(fastify.prisma, col.id, url)
      return reply.send({ url })
    },
  )
}

export default collectionCoverRoutes
