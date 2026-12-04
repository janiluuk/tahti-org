// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { nanoid } from 'nanoid'
import { MAX_IMAGE_BYTES } from '@tahti/images'
import {
  ImageOriginalPrepareResponseSchema,
  ImageOriginalPrepareSchema,
  ImageOriginalQuerySchema,
  ImageOriginalSaveSchema,
  ImageOriginalViewSchema,
  openApiBody,
  openApiResponse,
} from '@tahti/shared'
import { requireAuth } from '../../plugins/auth.js'
import { headObjectSize, presignedGetUrl, presignedPutUrl } from '../../lib/minio.js'
import {
  imageKeyFromUrl,
  originalsPrefix,
  ownsImageKey,
  storeUploadedOriginal,
} from '../../lib/image-originals.js'
import { handlerValidatedBody } from '../../lib/handler-validated-body.js'

const PRESIGN_TTL_SEC = 900
const VIEW_TTL_SEC = 3600
const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as const

type OriginalRow = {
  originalKey: string
  cropX: number
  cropY: number
  cropWidth: number
  cropHeight: number
}

async function viewOf(row: OriginalRow) {
  return {
    originalKey: row.originalKey,
    originalUrl: await presignedGetUrl(row.originalKey, VIEW_TTL_SEC),
    crop: { x: row.cropX, y: row.cropY, width: row.cropWidth, height: row.cropHeight },
  }
}

const imageOriginalRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.post(
    '/api/me/image-originals/prepare',
    {
      ...handlerValidatedBody,
      preHandler: requireAuth,
      schema: {
        body: openApiBody(ImageOriginalPrepareSchema, 'ImageOriginalPrepare'),
        tags: ['media'],
        description: 'Presigned upload for the full image behind a crop',
        response: openApiResponse(ImageOriginalPrepareResponseSchema, 'ImageOriginalPrepare'),
      },
    },
    async (request, reply) => {
      const parsed = ImageOriginalPrepareSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }
      if (parsed.data.size > MAX_IMAGE_BYTES) {
        return reply.status(413).send({ error: 'Image is too large (25 MB max)' })
      }
      const user = request.sessionUser!
      const originalKey = `${originalsPrefix(user.username)}${nanoid(12)}.${EXTENSIONS[parsed.data.contentType]}`
      const uploadUrl = await presignedPutUrl(
        originalKey,
        parsed.data.contentType,
        PRESIGN_TTL_SEC,
        parsed.data.size,
      )
      const expiresAt = new Date(Date.now() + PRESIGN_TTL_SEC * 1000).toISOString()
      return reply.send({ originalKey, uploadUrl, expiresAt })
    },
  )

  fastify.post(
    '/api/me/image-originals',
    {
      ...handlerValidatedBody,
      preHandler: requireAuth,
      schema: {
        body: openApiBody(ImageOriginalSaveSchema, 'ImageOriginalSave'),
        tags: ['media'],
        description: 'Keep the original of a cropped image for re-cropping',
        response: openApiResponse(ImageOriginalViewSchema, 'ImageOriginal'),
      },
    },
    async (request, reply) => {
      const parsed = ImageOriginalSaveSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }
      const user = request.sessionUser!
      const { imageKey, originalKey } = parsed.data
      if (
        !ownsImageKey(user.username, imageKey) ||
        !originalKey.startsWith(originalsPrefix(user.username)) ||
        originalKey.includes('..')
      ) {
        return reply.status(403).send({ error: 'Not your image' })
      }
      if ((await headObjectSize(imageKey)) == null) {
        return reply.status(400).send({ error: 'Image not found' })
      }

      // A re-crop reuses an original that is already stored upright and
      // capped, and its crop is already in those pixels.
      const known = await fastify.prisma.imageOriginal.findFirst({
        where: { userId: user.id, originalKey },
        select: { id: true },
      })
      let crop = parsed.data.crop
      if (!known) {
        const stored = await storeUploadedOriginal(originalKey, crop)
        if (!stored.ok) return reply.status(stored.status).send({ error: stored.error })
        crop = stored.crop
      }

      const data = {
        userId: user.id,
        originalKey,
        cropX: crop.x,
        cropY: crop.y,
        cropWidth: crop.width,
        cropHeight: crop.height,
      }
      const row = await fastify.prisma.imageOriginal.upsert({
        where: { imageKey },
        create: { imageKey, ...data },
        update: data,
      })
      return reply.send(await viewOf(row))
    },
  )

  fastify.get(
    '/api/me/image-originals',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['media'],
        description: 'The kept original and crop behind one of your images',
        response: openApiResponse(ImageOriginalViewSchema, 'ImageOriginal'),
      },
    },
    async (request, reply) => {
      const parsed = ImageOriginalQuerySchema.safeParse(request.query)
      if (!parsed.success) return reply.status(400).send({ error: 'Invalid query' })
      const imageKey = imageKeyFromUrl(parsed.data.imageUrl)
      const row = imageKey
        ? await fastify.prisma.imageOriginal.findFirst({
            where: { imageKey, userId: request.sessionUser!.id },
          })
        : null
      if (!row) return reply.status(404).send({ error: 'No original kept for this image' })
      return reply.send(await viewOf(row))
    },
  )
}

export default imageOriginalRoutes
