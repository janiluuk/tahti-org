// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { nanoid } from 'nanoid'
import {
  AvatarProxyQuerySchema,
  AvatarUploadCompleteResponseSchema,
  AvatarUploadCompleteSchema,
  AvatarUploadPrepareResponseSchema,
  AvatarUploadPrepareSchema,
  BackdropUploadCompleteResponseSchema,
  BackdropUploadCompleteSchema,
  BackdropUploadPrepareSchema,
  ImageFromUrlSchema,
  ImageUploadPrepareResponseSchema,
  LogoUploadCompleteResponseSchema,
  LogoUploadCompleteSchema,
  LogoUploadPrepareSchema,
  openApiBody,
  openApiResponse,
  openApiMediaResponse,
} from '@tahti/shared'
import { requireAuth } from '../../plugins/auth.js'
import { presignedPutUrl } from '../../lib/minio.js'
import { publicMediaUrl } from '../../lib/public-media-url.js'
import { fetchImageFromUrl } from '../../lib/fetch-image-url.js'
import { refreshAvatarPalette, setAvatarFromUrl } from '../../lib/avatar-from-url.js'
import { processStoredImage } from '../../lib/image-renditions.js'

const PRESIGN_TTL_SEC = 900

function avatarProxyErrorStatus(error: string): number {
  if (error.includes('Invalid') || error.includes('must be http')) return 400
  if (error.includes('too large')) return 413
  if (error.includes('JPEG') || error.includes('does not point')) return 415
  if (error.includes('disallowed') || error.includes('Redirects') || error.includes('resolve')) {
    return 422
  }
  return 502
}

const meAvatarRoutes: FastifyPluginAsync = async (fastify) => {
  // GET /api/me/profile/avatar/proxy — fetch an arbitrary pasted image URL server-side
  // and re-serve it same-origin, so the browser's crop canvas isn't CORS-tainted.
  fastify.get(
    '/api/me/profile/avatar/proxy',
    {
      preHandler: requireAuth,
      schema: {
        response: openApiMediaResponse('image/jpeg'),
        tags: ['channel'],
        description: 'Same-origin proxy for pasted avatar image URLs',
      },
    },
    async (request, reply) => {
      const parsed = AvatarProxyQuerySchema.safeParse(request.query)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid URL' })
      }

      // Same SSRF guards as /from-url (DNS/private-IP, no redirects, MIME + size).
      const fetched = await fetchImageFromUrl(parsed.data.url)
      if (!fetched.ok) {
        return reply.status(avatarProxyErrorStatus(fetched.error)).send({ error: fetched.error })
      }

      reply.header('Content-Type', fetched.contentType)
      reply.header('Cache-Control', 'private, no-store')
      return reply.send(fetched.bytes)
    },
  )

  fastify.post(
    '/api/me/profile/avatar/prepare',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['channel'],
        body: openApiBody(AvatarUploadPrepareSchema, 'AvatarUploadPrepareBody'),
        response: openApiResponse(AvatarUploadPrepareResponseSchema, 'AvatarUploadPrepare'),
      },
    },
    async (request, reply) => {
      const parsed = AvatarUploadPrepareSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }
      const user = request.sessionUser!

      const ext = parsed.data.filename.includes('.') ? parsed.data.filename.split('.').pop() : 'jpg'
      const uploadKey = `avatars/${user.username}/avatar-${nanoid(8)}.${ext}`
      const uploadUrl = await presignedPutUrl(uploadKey, parsed.data.contentType, PRESIGN_TTL_SEC)
      const expiresAt = new Date(Date.now() + PRESIGN_TTL_SEC * 1000).toISOString()

      return reply.send({ uploadKey, uploadUrl, expiresAt })
    },
  )

  fastify.post(
    '/api/me/profile/avatar/complete',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['channel'],
        body: openApiBody(AvatarUploadCompleteSchema, 'AvatarUploadCompleteBody'),
        response: openApiResponse(AvatarUploadCompleteResponseSchema, 'AvatarUploadComplete'),
      },
    },
    async (request, reply) => {
      const parsed = AvatarUploadCompleteSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }
      const user = request.sessionUser!

      const prefix = `avatars/${user.username}/`
      if (!parsed.data.uploadKey.startsWith(prefix)) {
        return reply.status(403).send({ error: 'Upload does not belong to this account' })
      }
      if (parsed.data.posterUploadKey && !parsed.data.posterUploadKey.startsWith(prefix)) {
        return reply.status(403).send({ error: 'Upload does not belong to this account' })
      }

      for (const key of [parsed.data.uploadKey, parsed.data.posterUploadKey]) {
        if (!key) continue
        const image = await processStoredImage(key, request.log)
        if (!image.ok) return reply.status(image.status).send({ error: image.error })
      }

      const avatarUrl = publicMediaUrl(parsed.data.uploadKey)
      if (!avatarUrl) {
        return reply.status(500).send({ error: 'Failed to resolve avatar URL' })
      }
      // Always set alongside avatarUrl (to null when absent) so switching from
      // an animated GIF back to a static avatar clears the stale poster frame.
      const avatarPosterUrl = parsed.data.posterUploadKey
        ? publicMediaUrl(parsed.data.posterUploadKey)
        : null
      await fastify.prisma.user.update({
        where: { id: user.id },
        data: { avatarUrl, avatarPosterUrl },
      })

      // Prefer the static poster for palette extraction when the avatar is an
      // animated GIF — Vibrant reads a single frame more reliably that way.
      refreshAvatarPalette(fastify.prisma, user.id, avatarPosterUrl ?? avatarUrl, fastify.log)

      return reply.send({ avatarUrl, avatarPosterUrl })
    },
  )

  fastify.post(
    '/api/me/profile/avatar/from-url',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['channel'],
        body: openApiBody(ImageFromUrlSchema, 'AvatarFromUrlBody'),
        response: openApiResponse(AvatarUploadCompleteResponseSchema, 'AvatarUploadFromUrl'),
      },
    },
    async (request, reply) => {
      const parsed = ImageFromUrlSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }
      const user = request.sessionUser!

      const result = await setAvatarFromUrl(
        fastify.prisma,
        user,
        parsed.data.sourceUrl,
        fastify.log,
      )
      if (!result.ok) return reply.status(result.status).send({ error: result.error })

      return reply.send({ avatarUrl: result.avatarUrl, avatarPosterUrl: null })
    },
  )

  // Backdrop (profile banner) upload — static image only, wide-aspect crop
  // applied client-side (ImageCropModal) before this pair is called.
  fastify.post(
    '/api/me/profile/backdrop/prepare',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['channel'],
        body: openApiBody(BackdropUploadPrepareSchema, 'BackdropUploadPrepareBody'),
        response: openApiResponse(ImageUploadPrepareResponseSchema, 'BackdropUploadPrepare'),
      },
    },
    async (request, reply) => {
      const parsed = BackdropUploadPrepareSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }
      const user = request.sessionUser!

      const ext = parsed.data.filename.includes('.') ? parsed.data.filename.split('.').pop() : 'jpg'
      const uploadKey = `avatars/${user.username}/backdrop-${nanoid(8)}.${ext}`
      const uploadUrl = await presignedPutUrl(uploadKey, parsed.data.contentType, PRESIGN_TTL_SEC)
      const expiresAt = new Date(Date.now() + PRESIGN_TTL_SEC * 1000).toISOString()

      return reply.send({ uploadKey, uploadUrl, expiresAt })
    },
  )

  fastify.post(
    '/api/me/profile/backdrop/complete',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['channel'],
        body: openApiBody(BackdropUploadCompleteSchema, 'BackdropUploadCompleteBody'),
        response: openApiResponse(BackdropUploadCompleteResponseSchema, 'BackdropUploadComplete'),
      },
    },
    async (request, reply) => {
      const parsed = BackdropUploadCompleteSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }
      const user = request.sessionUser!

      const prefix = `avatars/${user.username}/`
      if (!parsed.data.uploadKey.startsWith(prefix)) {
        return reply.status(403).send({ error: 'Upload does not belong to this account' })
      }

      const image = await processStoredImage(parsed.data.uploadKey, request.log)
      if (!image.ok) return reply.status(image.status).send({ error: image.error })

      const backdropUrl = publicMediaUrl(parsed.data.uploadKey)
      if (!backdropUrl) {
        return reply.status(500).send({ error: 'Failed to resolve backdrop URL' })
      }
      await fastify.prisma.user.update({
        where: { id: user.id },
        data: { backdropUrl },
      })

      return reply.send({ backdropUrl })
    },
  )

  // Logo upload — PNG/WebP only so alpha is preserved for overlays on avatar/cover.
  fastify.post(
    '/api/me/profile/logo/prepare',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['channel'],
        body: openApiBody(LogoUploadPrepareSchema, 'LogoUploadPrepareBody'),
        response: openApiResponse(ImageUploadPrepareResponseSchema, 'LogoUploadPrepare'),
      },
    },
    async (request, reply) => {
      const parsed = LogoUploadPrepareSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }
      const user = request.sessionUser!

      const ext = parsed.data.contentType === 'image/webp' ? 'webp' : 'png'
      const uploadKey = `avatars/${user.username}/logo-${nanoid(8)}.${ext}`
      const uploadUrl = await presignedPutUrl(uploadKey, parsed.data.contentType, PRESIGN_TTL_SEC)
      const expiresAt = new Date(Date.now() + PRESIGN_TTL_SEC * 1000).toISOString()

      return reply.send({ uploadKey, uploadUrl, expiresAt })
    },
  )

  fastify.post(
    '/api/me/profile/logo/complete',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['channel'],
        body: openApiBody(LogoUploadCompleteSchema, 'LogoUploadCompleteBody'),
        response: openApiResponse(LogoUploadCompleteResponseSchema, 'LogoUploadComplete'),
      },
    },
    async (request, reply) => {
      const parsed = LogoUploadCompleteSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }
      const user = request.sessionUser!

      const prefix = `avatars/${user.username}/`
      if (!parsed.data.uploadKey.startsWith(prefix)) {
        return reply.status(403).send({ error: 'Upload does not belong to this account' })
      }

      const image = await processStoredImage(parsed.data.uploadKey, request.log)
      if (!image.ok) return reply.status(image.status).send({ error: image.error })

      const logoUrl = publicMediaUrl(parsed.data.uploadKey)
      if (!logoUrl) {
        return reply.status(500).send({ error: 'Failed to resolve logo URL' })
      }
      // Default placement to AVATAR when first setting a logo with no prior placement.
      const existing = await fastify.prisma.user.findUnique({
        where: { id: user.id },
        select: { logoPlacement: true },
      })
      await fastify.prisma.user.update({
        where: { id: user.id },
        data: {
          logoUrl,
          logoPlacement: existing?.logoPlacement ?? 'AVATAR',
        },
      })

      return reply.send({ logoUrl })
    },
  )
}

export default meAvatarRoutes
