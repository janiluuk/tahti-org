// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  IdParamSchema,
  SoundMasteringReferenceUploadResponseSchema,
  SoundMasteringReferenceUploadSchema,
  SoundMasteringRenderSchema,
  SoundMasteringSaveResponseSchema,
  SoundMasteringStartResponseSchema,
  SoundMasteringStatusSchema,
  openApiBody,
  openApiResponse,
  openApiResponses,
  parseRouteParams,
} from '@tahti/shared'
import { ensureInitialVersion } from '@tahti/db'
import { requireAuth } from '../../plugins/auth.js'
import { auditLog } from '../../lib/audit.js'
import { objectExists, presignedGetUrl, presignedPutUrl } from '../../lib/minio.js'
import { enqueueMasterSound, enqueueVersionTranscode } from '../../lib/queue.js'
import { resolveSoundEditorSource } from '../../lib/sound-editor-source.js'
import { handlerValidatedBody } from '../../lib/handler-validated-body.js'
import { ownedItem } from './sound-editor-helpers.js'

const JobParamsSchema = z.object({ id: z.string().min(1), jobId: z.string().min(1) })

function referencePrefix(channelSlug: string, soundId: string): string {
  return `mastering-ref/${channelSlug}/${soundId}/`
}

function extension(filename: string): string {
  const match = /\.([a-z0-9]{1,5})$/i.exec(filename)
  return match ? match[1]!.toLowerCase() : 'audio'
}

function isPeakArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((peak) => typeof peak === 'number')
}

const meSoundMastering: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/me/sound/:id/mastering',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['channel'],
        description: "The track's latest reference mastering and its preview",
        response: openApiResponse(SoundMasteringStatusSchema, 'SoundMasteringStatus'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const item = await ownedItem(fastify, request.sessionUser!.id, routeParams.id)
      if (!item) return reply.status(404).send({ error: 'Sound item not found' })

      const job = await fastify.prisma.soundMasteringJob.findFirst({
        where: { soundId: item.id },
        orderBy: { createdAt: 'desc' },
      })
      if (!job) return reply.send({ job: null })
      const previewUrl =
        job.status === 'READY' && job.outputKey ? await presignedGetUrl(job.outputKey, 3600) : null
      return reply.send({
        job: {
          id: job.id,
          status: job.status,
          referenceName: job.referenceName,
          errorMessage: job.errorMessage,
          previewUrl,
          peaks: previewUrl && isPeakArray(job.peaks) ? job.peaks : null,
          versionId: job.versionId,
          expiresAt: job.expiresAt?.toISOString() ?? null,
          createdAt: job.createdAt.toISOString(),
        },
      })
    },
  )

  fastify.post(
    '/api/me/sound/:id/mastering/reference',
    {
      ...handlerValidatedBody,
      preHandler: requireAuth,
      schema: {
        body: openApiBody(SoundMasteringReferenceUploadSchema, 'SoundMasteringReferenceUpload'),
        tags: ['channel'],
        description: 'Upload link for the reference track mastering matches this track to',
        response: openApiResponse(
          SoundMasteringReferenceUploadResponseSchema,
          'SoundMasteringReferenceUploadResponse',
        ),
      },
    },
    async (request, reply) => {
      const parsed = SoundMasteringReferenceUploadSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: parsed.error.issues[0]?.message ?? 'Invalid request body' })
      }
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const item = await ownedItem(fastify, request.sessionUser!.id, routeParams.id)
      if (!item) return reply.status(404).send({ error: 'Sound item not found' })

      const key = `${referencePrefix(item.channel.slug, item.id)}${randomUUID()}.${extension(parsed.data.filename)}`
      const uploadUrl = await presignedPutUrl(
        key,
        parsed.data.contentType,
        900,
        parsed.data.sizeBytes,
      )
      return reply.send({ key, uploadUrl })
    },
  )

  fastify.post(
    '/api/me/sound/:id/mastering',
    {
      ...handlerValidatedBody,
      preHandler: requireAuth,
      schema: {
        body: openApiBody(SoundMasteringRenderSchema, 'SoundMasteringRender'),
        tags: ['channel'],
        description:
          'Master this track to an uploaded reference with Matchering, as a preview to compare',
        response: openApiResponses([
          {
            status: 202,
            schema: SoundMasteringStartResponseSchema,
            name: 'SoundMasteringStartResponse',
          },
        ]),
      },
    },
    async (request, reply) => {
      const parsed = SoundMasteringRenderSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: parsed.error.issues[0]?.message ?? 'Invalid request body' })
      }
      const user = request.sessionUser!
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id } = routeParams

      const item = await ownedItem(fastify, user.id, id)
      if (!item) return reply.status(404).send({ error: 'Sound item not found' })

      const { referenceKey, referenceName } = parsed.data
      if (
        !referenceKey.startsWith(referencePrefix(item.channel.slug, id)) ||
        referenceKey.includes('..')
      ) {
        return reply.status(400).send({ error: 'Upload the reference track for this track first' })
      }
      if ((await objectExists(referenceKey)) === false) {
        return reply.status(400).send({ error: 'The reference track has not finished uploading' })
      }
      const source = await resolveSoundEditorSource(fastify.prisma, id)
      if (!source) {
        return reply.status(409).send({ error: 'Sound item is not ready for mastering' })
      }
      const running = await fastify.prisma.soundMasteringJob.count({
        where: { soundId: id, status: { in: ['PENDING', 'PROCESSING'] } },
      })
      if (running > 0) {
        return reply.status(409).send({ error: 'This track is already being mastered' })
      }

      const job = await fastify.prisma.soundMasteringJob.create({
        data: {
          soundId: id,
          requestedById: user.id,
          referenceKey,
          referenceName: referenceName || null,
          status: 'PENDING',
        },
        select: { id: true, status: true },
      })
      await enqueueMasterSound({
        masteringJobId: job.id,
        soundId: id,
        channelSlug: item.channel.slug,
        sourceKey: source.sourceKey,
        referenceKey,
      })
      return reply.status(202).send({ jobId: job.id, status: job.status })
    },
  )

  fastify.post(
    '/api/me/sound/:id/mastering/:jobId/save',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['channel'],
        description:
          'Keep a mastered preview as a new version of the track (make it live from the versions list)',
        response: openApiResponses([
          {
            status: 201,
            schema: SoundMasteringSaveResponseSchema,
            name: 'SoundMasteringSaveResponse',
          },
        ]),
      },
    },
    async (request, reply) => {
      const params = JobParamsSchema.safeParse(request.params)
      if (!params.success) return reply.status(400).send({ error: 'Invalid path parameters' })
      const user = request.sessionUser!
      const item = await ownedItem(fastify, user.id, params.data.id)
      if (!item) return reply.status(404).send({ error: 'Sound item not found' })

      const job = await fastify.prisma.soundMasteringJob.findFirst({
        where: { id: params.data.jobId, soundId: item.id },
      })
      if (!job) return reply.status(404).send({ error: 'Mastering not found' })
      if (job.versionId) return reply.status(409).send({ error: 'Already saved as a version' })
      if (job.status !== 'READY' || !job.outputKey) {
        return reply.status(409).send({ error: 'The mastered preview is not ready' })
      }

      await ensureInitialVersion(fastify.prisma, item.id)
      const versionCount = await fastify.prisma.soundVersion.count({ where: { soundId: item.id } })
      const versionLabel = (
        job.referenceName ? `Mastered to ${job.referenceName}` : 'Mastered'
      ).slice(0, 120)
      const version = await fastify.prisma.$transaction(async (tx) => {
        const claimed = await tx.soundMasteringJob.updateMany({
          where: { id: job.id, versionId: null },
          data: { versionId: 'pending', expiresAt: null },
        })
        if (claimed.count === 0) return null
        const created = await tx.soundVersion.create({
          data: {
            soundId: item.id,
            versionNumber: versionCount + 1,
            versionLabel,
            rawKey: job.outputKey!,
            fileSizeBytes: 0,
            status: 'PENDING',
            isActive: false,
          },
          select: { id: true, versionNumber: true },
        })
        await tx.soundMasteringJob.update({
          where: { id: job.id },
          data: { versionId: created.id },
        })
        return created
      })
      if (!version) return reply.status(409).send({ error: 'Already saved as a version' })
      await enqueueVersionTranscode(version.id)
      await auditLog(fastify.prisma, {
        action: 'SOUND_EDIT_RENDER',
        actorId: user.id,
        targetId: item.id,
        meta: { versionId: version.id, mastering: true },
      })
      return reply.status(201).send({ versionId: version.id, versionNumber: version.versionNumber })
    },
  )
}

export default meSoundMastering
