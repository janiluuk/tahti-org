// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import type { Readable } from 'node:stream'
import { availableUserWhere, notifyBoardOfSupportTicket } from '@tahti/db'
import * as archiver from 'archiver'
import {
  AccountDeletionRequestSchema,
  AccountDeletionResponseSchema,
  PressKitSchema,
  PublicPressKitImageListSchema,
  UsernameParamSchema,
  openApiBody,
  openApiResponse,
  openApiResponses,
  parseRouteParams,
  openApiMediaResponse,
  LooseRecordSchema,
} from '@tahti/shared'
import { requireAuth, requireSession } from '../../plugins/auth.js'
import { buildPressKit, formatPressKitText } from '../../lib/press-kit.js'
import { buildActivityExport } from '../../lib/data-export.js'
import { getObjectStream } from '../../lib/minio.js'
import { publicMediaUrl } from '../../lib/public-media-url.js'
import { handlerValidatedBody } from '../../lib/handler-validated-body.js'

const mePrivacyRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/me/press-kit.json',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['channel'],
        description: 'M12: artist press kit JSON (includes contact email)',
        response: openApiResponse(PressKitSchema, 'PressKit'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const kit = await buildPressKit(fastify.prisma, user.username, { includeEmail: true })
      if (!kit) return reply.status(404).send({ error: 'Profile not found' })
      return reply.send(kit)
    },
  )

  fastify.get(
    '/api/me/data-export.json',
    {
      preHandler: requireAuth,
      schema: {
        response: openApiResponse(LooseRecordSchema, 'DataExport'),
        tags: ['channel'],
        description:
          'GDPR data export: profile, billing, uploads and activity of the signed-in user',
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const [profile, fanSubsAsArtist, fanSubsAsSubscriber, releases] = await Promise.all([
        fastify.prisma.user.findUnique({
          where: { id: user.id },
          select: {
            id: true,
            email: true,
            username: true,
            displayName: true,
            bio: true,
            tier: true,
            isMember: true,
            memberSince: true,
            createdAt: true,
            socialLinks: true,
            channel: { select: { slug: true, state: true } },
            notifyMoneyMovesEmail: true,
            notifyMoneyMovesInApp: true,
            notifyListenerActivityEmail: true,
            notifyWeeklyRecapEmail: true,
            notifyStudioJobsInApp: true,
            topListsOptOut: true,
            totpEnabledAt: true,
          },
        }),
        fastify.prisma.fanSubscription.findMany({
          where: { artistUserId: user.id },
          select: {
            tierName: true,
            amountCents: true,
            state: true,
            startedAt: true,
            subscriber: { select: { username: true } },
          },
        }),
        fastify.prisma.fanSubscription.findMany({
          where: { subscriberUserId: user.id },
          select: {
            tierName: true,
            amountCents: true,
            state: true,
            artist: { select: { username: true } },
          },
        }),
        fastify.prisma.release.findMany({
          where: { userId: user.id },
          orderBy: { releaseDate: 'asc' },
          select: {
            title: true,
            type: true,
            state: true,
            smartLinkSlug: true,
            releaseDate: true,
            genre: true,
            upc: true,
            pLine: true,
            labelImprint: true,
            commentary: true,
            credits: true,
            createdAt: true,
            tracks: {
              orderBy: { position: 'asc' },
              select: {
                position: true,
                title: true,
                isrc: true,
                durationSec: true,
                genre: true,
                tags: true,
                bpm: true,
                musicalKey: true,
                mixVersion: true,
                credits: true,
              },
            },
          },
        }),
      ])

      const activity = await buildActivityExport(fastify.prisma, user)

      return reply.send({
        exportedAt: new Date().toISOString(),
        profile,
        fanSubscriptionsAsArtist: fanSubsAsArtist,
        fanSubscriptionsAsSubscriber: fanSubsAsSubscriber,
        releases,
        ...activity,
      })
    },
  )

  fastify.post(
    '/api/me/account/deletion-request',
    {
      ...handlerValidatedBody,
      preHandler: requireSession,
      schema: {
        body: openApiBody(AccountDeletionRequestSchema, 'AccountDeletionRequest'),
        tags: ['channel'],
        description: 'M19: request account deletion (creates support ticket for board review)',
        response: openApiResponses([
          { status: 200, schema: AccountDeletionResponseSchema, name: 'AccountDeletionResponse' },
        ]),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const parsed = AccountDeletionRequestSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message ?? 'Invalid request body',
        })
      }

      const existing = await fastify.prisma.supportTicket.findFirst({
        where: {
          artistId: user.id,
          category: 'OTHER',
          status: { in: ['OPEN', 'IN_PROGRESS'] },
          subject: 'Account deletion request',
        },
      })
      if (existing) {
        return reply.send({ ok: true as const, ticketId: existing.id.toString() })
      }

      const ticket = await fastify.prisma.supportTicket.create({
        data: {
          artistId: user.id,
          subject: 'Account deletion request',
          message: parsed.data.reason,
          category: 'OTHER',
        },
      })
      await notifyBoardOfSupportTicket(
        fastify.prisma,
        { subject: ticket.subject },
        'new',
        user.id,
      ).catch((err: unknown) => fastify.log.warn({ err }, 'account deletion board notice failed'))

      return reply.send({ ok: true as const, ticketId: ticket.id.toString() })
    },
  )
}

export default mePrivacyRoutes

const publicPressKitRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/v1/u/:username/press-kit.json',
    {
      schema: {
        tags: ['releases'],
        description: 'M12: public press kit JSON for promoters and press',
        response: openApiResponse(PressKitSchema, 'PressKit'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(UsernameParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const kit = await buildPressKit(fastify.prisma, routeParams.username)
      if (!kit) return reply.status(404).send({ error: 'Artist not found' })
      return reply.send(kit)
    },
  )

  // GET /api/v1/u/:username/press-kit-images.json — public gallery, empty unless the
  // channel opted in via pressKitGalleryPublic.
  fastify.get(
    '/api/v1/u/:username/press-kit-images.json',
    {
      schema: {
        tags: ['releases'],
        description: 'Public press-kit image gallery (empty unless the artist made it public)',
        response: openApiResponse(PublicPressKitImageListSchema, 'PublicPressKitImageList'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(UsernameParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })

      const channel = await fastify.prisma.channel.findFirst({
        where: { user: { username: routeParams.username, ...availableUserWhere } },
        select: { id: true, pressKitGalleryPublic: true },
      })
      if (!channel || !channel.pressKitGalleryPublic) return reply.send([])

      const rows = await fastify.prisma.pressKitImage.findMany({
        where: { channelId: channel.id },
        orderBy: { position: 'asc' },
        select: { id: true, imageKey: true, title: true },
      })
      return reply.send(
        rows.map((r) => ({ id: r.id, imageUrl: publicMediaUrl(r.imageKey), title: r.title })),
      )
    },
  )

  // GET /api/v1/u/:username/press-kit.zip — bio.txt + the images the artist marked
  // includeInZip, for clubs/promoters. Not gated on pressKitGalleryPublic: an artist
  // can maintain a downloadable kit without publishing a gallery on their page.
  fastify.get(
    '/api/v1/u/:username/press-kit.zip',
    {
      schema: {
        response: openApiMediaResponse('application/zip'),
        tags: ['releases'],
        description: 'Downloadable press-kit zip: bio.txt + selected promo images',
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(UsernameParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })

      const [kit, channel] = await Promise.all([
        buildPressKit(fastify.prisma, routeParams.username),
        fastify.prisma.channel.findFirst({
          where: { user: { username: routeParams.username } },
          select: { id: true },
        }),
      ])
      if (!kit) return reply.status(404).send({ error: 'Artist not found' })

      const images = channel
        ? await fastify.prisma.pressKitImage.findMany({
            where: { channelId: channel.id, includeInZip: true },
            orderBy: { position: 'asc' },
          })
        : []

      reply.header('Content-Type', 'application/zip')
      reply.header(
        'Content-Disposition',
        `attachment; filename="${routeParams.username}-press-kit.zip"`,
      )

      const archive = new archiver.ZipArchive({ zlib: { level: 9 } })
      archive.append(formatPressKitText(kit), { name: 'bio.txt' })
      for (const img of images) {
        try {
          const { body } = await getObjectStream(img.imageKey)
          const ext = img.imageKey.includes('.') ? img.imageKey.split('.').pop() : 'jpg'
          const safeName = (img.title?.trim() || img.imageKey.split('/').pop() || img.id)
            .replace(/[^a-z0-9-_ ]/gi, '')
            .slice(0, 80)
          archive.append(body as unknown as Readable, { name: `images/${safeName}.${ext}` })
        } catch (err) {
          fastify.log.warn(err, `press-kit zip: failed to fetch image ${img.imageKey}`)
        }
      }
      void archive.finalize()

      return reply.send(archive)
    },
  )
}

export { publicPressKitRoutes }
