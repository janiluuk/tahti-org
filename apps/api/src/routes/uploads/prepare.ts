// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { nanoid } from 'nanoid'
import {
  PrepareUploadResponseSchema,
  PrepareUploadSchema,
  openApiResponse,
  openApiBody,
} from '@tahti/shared'
import { restrictionErrorMessage } from '@tahti/db'
import { requireAuth } from '../../plugins/auth.js'
import { presignedPutUrl } from '../../lib/minio.js'
import { titleFromFilename } from '../../lib/upload-title.js'
import { handlerValidatedBody } from '../../lib/handler-validated-body.js'

const PRESIGN_TTL_SEC = 900

const prepareUploadRoute: FastifyPluginAsync = async (fastify) => {
  fastify.post(
    '/api/uploads/prepare',
    {
      preHandler: requireAuth,
      ...handlerValidatedBody,
      schema: {
        tags: ['imports'],
        summary: 'Prepare a local or stash audio upload',
        description:
          'Presigned PUT URL for a sound source upload (prepare → object store → complete). Catalog importPath for both the local-upload and stash providers.',
        body: openApiBody(PrepareUploadSchema, 'PrepareUploadBody'),
        response: openApiResponse(PrepareUploadResponseSchema, 'PrepareUpload'),
      },
    },
    async (request, reply) => {
      const parsed = PrepareUploadSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({
          error: 'Validation error',
          issues: parsed.error.issues.map((i) => ({ path: i.path, message: i.message })),
        })
      }

      const { filename, contentType, fileSizeBytes } = parsed.data
      const user = request.sessionUser!
      const title =
        parsed.data.title ?? titleFromFilename(filename, [user.displayName, user.username])

      const uploadBanError = await restrictionErrorMessage(fastify.prisma, user.id, 'UPLOAD')
      if (uploadBanError) return reply.status(403).send({ error: uploadBanError })

      const channel = await fastify.prisma.channel.findUnique({
        where: { userId: user.id },
        select: { slug: true },
      })

      if (!channel) {
        return reply.status(404).send({ error: 'Channel not found' })
      }

      const ext = filename.includes('.') ? filename.split('.').pop() : 'mp3'
      const uploadId = `raw/${channel.slug}/${nanoid(16)}.${ext}`

      const uploadUrl = await presignedPutUrl(uploadId, contentType, PRESIGN_TTL_SEC, fileSizeBytes)
      const expiresAt = new Date(Date.now() + PRESIGN_TTL_SEC * 1000).toISOString()

      return reply.status(200).send({ uploadId, uploadUrl, expiresAt, title })
    },
  )
}

export default prepareUploadRoute
