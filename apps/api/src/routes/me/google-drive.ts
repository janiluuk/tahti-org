// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { randomBytes } from 'node:crypto'
import type { FastifyPluginAsync } from 'fastify'
import { restrictionErrorMessage } from '@tahti/db'
import {
  CloudImportJobListSchema,
  CloudImportJobStatusSchema,
  GoogleDriveConnectStatusSchema,
  GoogleDriveImportRequestSchema,
  GoogleDriveImportResponseSchema,
  GoogleDrivePickerConfigSchema,
  exchangeGoogleDriveCode,
  titleFromDriveFileName,
  PROVIDER_NOT_CONNECTED,
  openApiRedirectResponse,
  openApiBody,
  openApiResponse,
  openApiResponses,
} from '@tahti/shared'
import { requireAuth } from '../../plugins/auth.js'
import { config } from '../../config.js'
import { encryptStreamKey } from '../../lib/stream-key-enc.js'
import {
  buildGoogleDriveAuthorizeUrl,
  clearGoogleDriveConnection,
  getValidGoogleDriveAccessToken,
  googleDriveConfigured,
  googleDrivePickerConfigured,
} from '../../lib/google-drive-session.js'
import { enqueueCloudImportGoogleDrive } from '../../lib/queue.js'
import { auditLog } from '../../lib/audit.js'
import { handlerValidatedBody } from '../../lib/handler-validated-body.js'

const OAUTH_STATE_MAX_AGE_SEC = 600

const googleDriveRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/me/google-drive',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['imports'],
        summary: 'Google Drive connection status',
        description:
          'Whether the caller has connected Google Drive, and whether this server has Google Drive OAuth configured (client id and secret).',
        response: openApiResponse(GoogleDriveConnectStatusSchema, 'GoogleDriveConnectStatus'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const row = await fastify.prisma.user.findUnique({
        where: { id: user.id },
        select: { googleDriveAccessTokenEnc: true },
      })
      return reply.send({
        connected: Boolean(row?.googleDriveAccessTokenEnc),
        configured: googleDriveConfigured(),
      })
    },
  )

  fastify.get(
    '/api/me/google-drive/oauth/start',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['imports'],
        summary: 'Start Google Drive OAuth',
        description:
          'Browser navigation, not a fetch: sets a short-lived state cookie and redirects to Google. Answers 503 when Google Drive OAuth is not configured.',
        response: openApiRedirectResponse(302),
      },
    },
    async (request, reply) => {
      if (!googleDriveConfigured()) {
        return reply.status(503).send({ error: 'Google Drive OAuth is not configured' })
      }

      const state = randomBytes(16).toString('hex')
      reply.setCookie(config.googleDrive.oauthStateCookie, state, {
        httpOnly: true,
        secure: config.isProd,
        sameSite: 'lax',
        maxAge: OAUTH_STATE_MAX_AGE_SEC,
        path: '/',
      })

      return reply.redirect(302, buildGoogleDriveAuthorizeUrl(state))
    },
  )

  fastify.get(
    '/api/me/google-drive/oauth/callback',
    {
      schema: {
        tags: ['imports'],
        summary: 'Google Drive OAuth callback',
        description:
          'Google redirects the browser here with `code` and `state`. Always redirects to the dashboard import page with `?gd=connected`, `?gd=error` or `?gd=login`.',
        response: openApiRedirectResponse(302),
      },
    },
    async (request, reply) => {
      const query = request.query as Record<string, string>
      const code = query.code
      const state = query.state

      const cookieState = request.cookies[config.googleDrive.oauthStateCookie]
      if (!code || !state || state !== cookieState) {
        return reply.redirect(302, `${config.appUrl}/dashboard/upload/import/google-drive?gd=error`)
      }

      // SEC-014: use request.sessionUser (populated by the global auth
      // preHandler via lib/session.ts's validateSession) instead of
      // re-deriving it from the raw cookie — the manual version below skipped
      // validateSession's session.user.deletedAt check.
      if (!request.sessionUser) {
        return reply.redirect(302, `${config.appUrl}/dashboard/upload/import/google-drive?gd=login`)
      }
      const sessionUserId = request.sessionUser.id

      try {
        const tokenData = await exchangeGoogleDriveCode(
          {
            clientId: config.googleDrive.clientId,
            clientSecret: config.googleDrive.clientSecret,
          },
          code,
          config.googleDrive.redirectUri,
        )

        await fastify.prisma.user.update({
          where: { id: sessionUserId },
          data: {
            googleDriveAccessTokenEnc: encryptStreamKey(tokenData.access_token),
            ...(tokenData.refresh_token
              ? { googleDriveRefreshTokenEnc: encryptStreamKey(tokenData.refresh_token) }
              : {}),
          },
        })

        reply.clearCookie(config.googleDrive.oauthStateCookie, { path: '/' })
        return reply.redirect(
          302,
          `${config.appUrl}/dashboard/upload/import/google-drive?gd=connected`,
        )
      } catch {
        return reply.redirect(302, `${config.appUrl}/dashboard/upload/import/google-drive?gd=error`)
      }
    },
  )

  fastify.delete(
    '/api/me/google-drive',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['imports'],
        summary: 'Disconnect Google Drive',
        description:
          'Clears the stored Google Drive tokens. Same `{ connected, configured }` body as status.',
        response: openApiResponse(GoogleDriveConnectStatusSchema, 'GoogleDriveConnectStatus'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      await clearGoogleDriveConnection(fastify.prisma, user.id)
      return reply.send({
        connected: false,
        configured: googleDriveConfigured(),
      })
    },
  )

  fastify.get(
    '/api/me/google-drive/picker-config',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['imports'],
        summary: 'Google Picker config for Drive import',
        description:
          'Short-lived access token plus Picker API keys. Answers 503 when Picker is not configured, 403 `PROVIDER_NOT_CONNECTED` when the caller has not connected Drive. File picking is Picker, not a REST listPath.',
        response: openApiResponse(GoogleDrivePickerConfigSchema, 'GoogleDrivePickerConfig'),
      },
    },
    async (request, reply) => {
      if (!googleDrivePickerConfigured()) {
        return reply.status(503).send({ error: 'Google Drive Picker is not configured' })
      }

      const user = request.sessionUser!
      let accessToken: string
      try {
        accessToken = await getValidGoogleDriveAccessToken(fastify.prisma, user.id)
      } catch {
        return reply
          .status(403)
          .send({ error: 'Google Drive account not connected', code: PROVIDER_NOT_CONNECTED })
      }

      return reply.send({
        clientId: config.googleDrive.clientId,
        developerKey: config.googleDrive.developerKey,
        accessToken,
      })
    },
  )

  fastify.post(
    '/api/me/google-drive/import',
    {
      ...handlerValidatedBody,
      preHandler: requireAuth,
      schema: {
        body: openApiBody(GoogleDriveImportRequestSchema, 'GoogleDriveImportRequest'),
        tags: ['imports'],
        summary: 'Queue Google Drive files for import',
        description:
          'JSON body `{ files: [{ fileId, name, mimeType? }] }` (1–20). Answers 202 with one cloud-import job per file; poll GET /api/me/cloud-import/jobs.',
        response: openApiResponses([
          {
            status: 202,
            schema: GoogleDriveImportResponseSchema,
            name: 'GoogleDriveImportResponse',
          },
        ]),
      },
    },
    async (request, reply) => {
      const parsed = GoogleDriveImportRequestSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({
          error: 'Validation error',
          issues: parsed.error.issues.map((i) => ({ path: i.path, message: i.message })),
        })
      }

      const user = request.sessionUser!
      const uploadBanError = await restrictionErrorMessage(fastify.prisma, user.id, 'UPLOAD')
      if (uploadBanError) return reply.status(403).send({ error: uploadBanError })

      const channel = await fastify.prisma.channel.findUnique({
        where: { userId: user.id },
        select: { id: true },
      })
      if (!channel) {
        return reply.status(404).send({ error: 'Channel not found' })
      }

      const row = await fastify.prisma.user.findUnique({
        where: { id: user.id },
        select: { googleDriveAccessTokenEnc: true },
      })
      if (!row?.googleDriveAccessTokenEnc) {
        return reply
          .status(403)
          .send({ error: 'Google Drive account not connected', code: PROVIDER_NOT_CONNECTED })
      }

      const imports = []
      for (const file of parsed.data.files) {
        const job = await fastify.prisma.cloudImportJob.create({
          data: {
            userId: user.id,
            source: 'GOOGLE_DRIVE',
            externalFileId: file.fileId,
            fileName: file.name,
            status: 'QUEUED',
          },
        })
        await auditLog(fastify.prisma, {
          action: 'CONTENT_UPLOAD',
          actorId: user.id,
          targetId: job.id,
          meta: {
            source: 'GOOGLE_DRIVE',
            event: 'cloud_import_job_created',
            externalFileId: file.fileId,
            fileName: file.name,
          },
        })
        await enqueueCloudImportGoogleDrive(job.id)
        imports.push({
          cloudImportJobId: job.id,
          title: titleFromDriveFileName(file.name, [user.displayName, user.username]),
          status: 'queued' as const,
        })
      }

      return reply.status(202).send({ imports })
    },
  )

  fastify.get(
    '/api/me/cloud-import/jobs',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['imports'],
        summary: 'Recent cloud import jobs',
        description:
          'Progress UI for Google Drive and SoundCloud queued imports. Poll after a 202 from those import routes.',
        response: openApiResponse(CloudImportJobListSchema, 'CloudImportJobList'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const jobs = await fastify.prisma.cloudImportJob.findMany({
        where: { userId: user.id },
        orderBy: { queuedAt: 'desc' },
        take: 20,
        select: {
          id: true,
          source: true,
          fileName: true,
          status: true,
          error: true,
          soundId: true,
          bytesTransferred: true,
          queuedAt: true,
          completedAt: true,
        },
      })

      return reply.send({
        jobs: jobs.map((job) => ({
          id: job.id,
          source: job.source,
          fileName: job.fileName,
          status: job.status,
          error: job.error,
          soundId: job.soundId,
          bytesTransferred: job.bytesTransferred !== null ? Number(job.bytesTransferred) : null,
          queuedAt: job.queuedAt,
          completedAt: job.completedAt,
        })),
      })
    },
  )

  fastify.get(
    '/api/me/cloud-import/jobs/:jobId',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['imports'],
        summary: 'One cloud import job',
        description:
          'Status of a single Google Drive or SoundCloud cloud-import job owned by the caller.',
        response: openApiResponse(CloudImportJobStatusSchema, 'CloudImportJobStatus'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const { jobId } = request.params as { jobId: string }
      const job = await fastify.prisma.cloudImportJob.findFirst({
        where: { id: jobId, userId: user.id },
        select: {
          id: true,
          source: true,
          fileName: true,
          status: true,
          error: true,
          soundId: true,
          bytesTransferred: true,
          queuedAt: true,
          completedAt: true,
        },
      })
      if (!job) return reply.status(404).send({ error: 'Import job not found' })

      return reply.send({
        id: job.id,
        source: job.source,
        fileName: job.fileName,
        status: job.status,
        error: job.error,
        soundId: job.soundId,
        bytesTransferred: job.bytesTransferred !== null ? Number(job.bytesTransferred) : null,
        queuedAt: job.queuedAt,
        completedAt: job.completedAt,
      })
    },
  )
}

export default googleDriveRoutes
