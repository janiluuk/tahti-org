// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { nanoid } from 'nanoid'
import {
  CHANNEL_BACKDROP_MAX_BYTES,
  ChannelBackdropUploadCompleteResponseSchema,
  ChannelBackdropUploadCompleteSchema,
  ChannelBackdropUploadPrepareSchema,
  ImageUploadPrepareResponseSchema,
  isBackdropVideoRenditionKey,
  isVideoKey,
  openApiBody,
  openApiResponse,
} from '@tahti/shared'
import { requireAuth } from '../../plugins/auth.js'
import { deleteObject, headObjectSize, presignedPutUrl } from '../../lib/minio.js'
import { enqueueTranscodeBackdropVideo } from '../../lib/queue.js'
import { publicMediaUrl } from '../../lib/public-media-url.js'
import { handlerValidatedBody } from '../../lib/handler-validated-body.js'

const PRESIGN_TTL_SEC = 900

/** Channel header backdrop upload (Channel Designer's "Video or image
 * backdrop" picker) — the one upload slot that accepts either a short video
 * loop or a static image into the same `Channel.videoBackgroundUrl` column.
 * No DB write here: the client persists the resulting URL itself via the
 * existing `PATCH /api/me/channel/visual` (ChannelVisualPatchSchema), which
 * enforces the direct-video-file requirement only when headerStyle is
 * VIDEO_LOOP. A video upload is also queued for `transcode-backdrop-video`,
 * which writes the `.h720.mp4` / `.h1080.mp4` / `.poster.jpg` renditions the
 * client derives from this URL. */
const meChannelBackdropRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.post(
    '/api/me/channel/video-background/prepare',
    {
      ...handlerValidatedBody,
      preHandler: requireAuth,
      schema: {
        body: openApiBody(ChannelBackdropUploadPrepareSchema, 'ChannelBackdropUploadPrepare'),
        tags: ['channel'],
        response: openApiResponse(ImageUploadPrepareResponseSchema, 'ChannelBackdropUploadPrepare'),
      },
    },
    async (request, reply) => {
      const parsed = ChannelBackdropUploadPrepareSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }
      const user = request.sessionUser!

      const ext = parsed.data.filename.includes('.') ? parsed.data.filename.split('.').pop() : 'mp4'
      const uploadKey = `channel-backdrops/${user.username}/${nanoid(10)}.${ext}`
      const uploadUrl = await presignedPutUrl(uploadKey, parsed.data.contentType, PRESIGN_TTL_SEC)
      const expiresAt = new Date(Date.now() + PRESIGN_TTL_SEC * 1000).toISOString()

      return reply.send({ uploadKey, uploadUrl, expiresAt })
    },
  )

  fastify.post(
    '/api/me/channel/video-background/complete',
    {
      ...handlerValidatedBody,
      preHandler: requireAuth,
      schema: {
        body: openApiBody(ChannelBackdropUploadCompleteSchema, 'ChannelBackdropUploadComplete'),
        tags: ['channel'],
        response: openApiResponse(
          ChannelBackdropUploadCompleteResponseSchema,
          'ChannelBackdropUploadComplete',
        ),
      },
    },
    async (request, reply) => {
      const parsed = ChannelBackdropUploadCompleteSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }
      const user = request.sessionUser!

      const { uploadKey } = parsed.data
      const prefix = `channel-backdrops/${user.username}/`
      if (!uploadKey.startsWith(prefix)) {
        return reply.status(403).send({ error: 'Upload does not belong to this account' })
      }
      if (isBackdropVideoRenditionKey(uploadKey)) {
        return reply.status(400).send({ error: 'Not an uploaded backdrop' })
      }

      if (isVideoKey(uploadKey)) {
        const sizeBytes = await headObjectSize(uploadKey)
        if (sizeBytes === null) {
          return reply.status(400).send({ error: 'Upload not found' })
        }
        // The presigned PUT does not bind the declared size, so the stored
        // object is the only reliable check.
        if (sizeBytes > CHANNEL_BACKDROP_MAX_BYTES) {
          await deleteObject(uploadKey)
          return reply.status(413).send({ error: 'Backdrop video is too large' })
        }
        await enqueueTranscodeBackdropVideo(uploadKey)
      }

      const videoBackgroundUrl = publicMediaUrl(uploadKey)
      if (!videoBackgroundUrl) {
        return reply.status(500).send({ error: 'Failed to resolve backdrop URL' })
      }

      return reply.send({ videoBackgroundUrl })
    },
  )
}

export default meChannelBackdropRoutes
