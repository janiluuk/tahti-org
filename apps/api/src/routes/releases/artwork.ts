// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { nanoid } from 'nanoid'
import {
  IdParamSchema,
  ImageFromUrlSchema,
  ReleaseArtworkCompleteSchema,
  ReleaseArtworkCompleteResponseSchema,
  ReleaseArtworkPrepareSchema,
  ReleaseArtworkPrepareResponseSchema,
  openApiBody,
  openApiResponse,
  parseRouteParams,
} from '@tahti/shared'
import { requireAuth } from '../../plugins/auth.js'
import { presignedPutUrl } from '../../lib/minio.js'
import { resolveReleaseArtworkUrl } from '../../lib/release-artwork.js'
import { extractPalette } from '../../lib/palette-extract.js'
import { extFromMime, fetchImageFromUrl } from '../../lib/fetch-image-url.js'
import { processStoredImage, storeFetchedImage } from '../../lib/image-renditions.js'
import { handlerValidatedBody } from '../../lib/handler-validated-body.js'

const PRESIGN_TTL_SEC = 900
const releaseArtworkRoutes: FastifyPluginAsync = async (fastify) => {
  async function ownedRelease(userId: string, releaseId: string) {
    return fastify.prisma.release.findFirst({
      where: { id: releaseId, userId },
      select: { id: true, user: { select: { username: true } } },
    })
  }

  async function attachArtwork(id: string, uploadKey: string) {
    const updated = await fastify.prisma.release.update({
      where: { id },
      data: { artworkKey: uploadKey, artworkUrl: null },
      select: { id: true, artworkKey: true, artworkUrl: true },
    })

    const artworkUrl = await resolveReleaseArtworkUrl(updated)

    // Fire-and-forget palette extraction — don't block the response
    if (artworkUrl) {
      extractPalette(artworkUrl)
        .then(async (palette) => {
          if (!palette) return
          const current = await fastify.prisma.release.findUnique({
            where: { id },
            select: { colorSchemeJson: true },
          })
          const paletteStr = JSON.stringify(palette)
          return fastify.prisma.release.update({
            where: { id },
            data: {
              paletteJson: paletteStr,
              ...(current?.colorSchemeJson ? {} : { colorSchemeJson: paletteStr }),
            },
          })
        })
        .catch(() => undefined)
    }

    return { artworkUrl, artworkKey: updated.artworkKey }
  }

  fastify.post(
    '/api/me/releases/:id/artwork/prepare',
    {
      ...handlerValidatedBody,
      preHandler: requireAuth,
      schema: {
        body: openApiBody(ReleaseArtworkPrepareSchema, 'ReleaseArtworkPrepare'),
        tags: ['releases'],
        response: openApiResponse(ReleaseArtworkPrepareResponseSchema, 'ReleaseArtworkPrepare'),
      },
    },
    async (request, reply) => {
      const parsed = ReleaseArtworkPrepareSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }

      const user = request.sessionUser!
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id } = routeParams
      const release = await ownedRelease(user.id, id)
      if (!release) return reply.status(404).send({ error: 'Release not found' })

      const ext = parsed.data.filename.includes('.') ? parsed.data.filename.split('.').pop() : 'jpg'
      const uploadKey = `releases/${release.user.username}/${id}/artwork-${nanoid(8)}.${ext}`
      const uploadUrl = await presignedPutUrl(uploadKey, parsed.data.contentType, PRESIGN_TTL_SEC)
      const expiresAt = new Date(Date.now() + PRESIGN_TTL_SEC * 1000).toISOString()

      return reply.send({ uploadKey, uploadUrl, expiresAt })
    },
  )

  fastify.post(
    '/api/me/releases/:id/artwork/complete',
    {
      ...handlerValidatedBody,
      preHandler: requireAuth,
      schema: {
        body: openApiBody(ReleaseArtworkCompleteSchema, 'ReleaseArtworkComplete'),
        tags: ['releases'],
        response: openApiResponse(ReleaseArtworkCompleteResponseSchema, 'ReleaseArtworkComplete'),
      },
    },
    async (request, reply) => {
      const parsed = ReleaseArtworkCompleteSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }

      const user = request.sessionUser!
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id } = routeParams
      const release = await ownedRelease(user.id, id)
      if (!release) return reply.status(404).send({ error: 'Release not found' })

      const prefix = `releases/${release.user.username}/${id}/`
      if (!parsed.data.uploadKey.startsWith(prefix)) {
        return reply.status(403).send({ error: 'Upload does not belong to this release' })
      }

      const image = await processStoredImage(parsed.data.uploadKey, request.log)
      if (!image.ok) return reply.status(image.status).send({ error: image.error })

      const result = await attachArtwork(id, parsed.data.uploadKey)
      return reply.send(result)
    },
  )

  fastify.post(
    '/api/me/releases/:id/artwork/from-url',
    {
      ...handlerValidatedBody,
      preHandler: requireAuth,
      schema: {
        body: openApiBody(ImageFromUrlSchema, 'ImageFromUrl'),
        tags: ['releases'],
        response: openApiResponse(ReleaseArtworkCompleteResponseSchema, 'ReleaseArtworkFromUrl'),
      },
    },
    async (request, reply) => {
      const parsed = ImageFromUrlSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }

      const user = request.sessionUser!
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id } = routeParams
      const release = await ownedRelease(user.id, id)
      if (!release) return reply.status(404).send({ error: 'Release not found' })

      const fetched = await fetchImageFromUrl(parsed.data.sourceUrl)
      if (!fetched.ok) return reply.status(422).send({ error: fetched.error })

      const uploadKey = `releases/${release.user.username}/${id}/artwork-${nanoid(8)}.${extFromMime(fetched.contentType)}`
      const stored = await storeFetchedImage(
        uploadKey,
        fetched.bytes,
        fetched.contentType,
        request.log,
      )
      if (!stored.ok) return reply.status(422).send({ error: stored.error })

      const result = await attachArtwork(id, uploadKey)
      return reply.send(result)
    },
  )

  fastify.delete(
    '/api/me/releases/:id/artwork',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['releases'],
        response: openApiResponse(ReleaseArtworkCompleteResponseSchema, 'ReleaseArtworkDelete'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id } = routeParams
      const release = await ownedRelease(user.id, id)
      if (!release) return reply.status(404).send({ error: 'Release not found' })

      await fastify.prisma.release.update({
        where: { id },
        data: { artworkKey: null, artworkUrl: null },
      })

      return reply.send({ artworkUrl: null, artworkKey: null })
    },
  )
}

export default releaseArtworkRoutes
