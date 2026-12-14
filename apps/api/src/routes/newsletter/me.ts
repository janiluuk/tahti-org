// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { nanoid } from 'nanoid'
import { availableUserWhere } from '@tahti/db'
import {
  DraftIdParamSchema,
  NewsletterDraftListQuerySchema,
  NewsletterDraftPagedListSchema,
  NewsletterDraftSchema,
  NewsletterDraftViewSchema,
  NewsletterMySubscriptionSchema,
  NewsletterSendSchema,
  NewsletterSubscriberStatsSchema,
  UsernameParamSchema,
  openApiBody,
  openApiResponse,
  parseRouteParams,
  openApiNoContentResponse,
  NewsletterSendQueuedSchema,
} from '@tahti/shared'
import { requireAuth } from '../../plugins/auth.js'
import { mediaQueue } from '../../lib/queue.js'
import { recordMentions } from '../../lib/mentions.js'
import { artistOffersFanNewsletter, fanOnlyNewsletterSubscriberIds } from '../../lib/fan-perks.js'
import { handlerValidatedBody } from '../../lib/handler-validated-body.js'

function zodError(
  reply: { status: (n: number) => { send: (b: unknown) => unknown } },
  err: { issues: Array<{ message?: string }> },
) {
  return reply.status(400).send({ error: err.issues[0]?.message ?? 'Invalid request body' })
}

// M13 — artist newsletter management (auth required)
const newsletterMeRoutes: FastifyPluginAsync = async (fastify) => {
  // GET /api/me/newsletter/subscribers — subscriber count + recent growth
  fastify.get(
    '/api/me/newsletter/subscribers',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['newsletter'],
        response: openApiResponse(NewsletterSubscriberStatsSchema, 'NewsletterSubscriberStats'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!

      const [total, confirmed, recent, fanSubscriberIds] = await Promise.all([
        fastify.prisma.newsletterSubscriber.count({ where: { artistUserId: user.id } }),
        fastify.prisma.newsletterSubscriber.count({
          where: { artistUserId: user.id, confirmedAt: { not: null }, unsubscribedAt: null },
        }),
        fastify.prisma.newsletterSubscriber.count({
          where: {
            artistUserId: user.id,
            confirmedAt: { not: null, gte: new Date(Date.now() - 30 * 24 * 3600 * 1000) },
            unsubscribedAt: null,
          },
        }),
        fanOnlyNewsletterSubscriberIds(fastify.prisma, user.id),
      ])

      return reply.send({
        total,
        confirmed,
        newLast30Days: recent,
        fanSubscriberCount: fanSubscriberIds.length,
      })
    },
  )

  // POST /api/me/newsletter/drafts — save a draft
  fastify.post(
    '/api/me/newsletter/drafts',
    {
      ...handlerValidatedBody,
      preHandler: requireAuth,
      schema: {
        body: openApiBody(NewsletterDraftSchema, 'NewsletterDraft'),
        tags: ['newsletter'],
        response: openApiResponse(NewsletterDraftViewSchema, 'NewsletterDraft'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const parsed = NewsletterDraftSchema.safeParse(request.body)
      if (!parsed.success) return zodError(reply, parsed.error)
      const body = parsed.data

      const draft = await fastify.prisma.newsletterDraft.create({
        data: {
          userId: user.id,
          subject: body.subject,
          bodyMd: body.bodyMd,
          state: 'DRAFT',
          subscribersOnly: body.subscribersOnly ?? false,
        },
      })

      return reply.status(201).send(draft)
    },
  )

  // GET /api/me/newsletter/drafts — list drafts + past sends
  fastify.get(
    '/api/me/newsletter/drafts',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['newsletter'],
        description: 'PERF-008: paginated draft + past-send list',
        response: openApiResponse(NewsletterDraftPagedListSchema, 'NewsletterDraftPagedList'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const parsedQuery = NewsletterDraftListQuerySchema.safeParse(request.query)
      if (!parsedQuery.success) {
        return reply
          .status(400)
          .send({ error: parsedQuery.error.issues[0]?.message ?? 'Invalid query' })
      }
      const { page, limit } = parsedQuery.data

      const [total, drafts] = await Promise.all([
        fastify.prisma.newsletterDraft.count({ where: { userId: user.id } }),
        fastify.prisma.newsletterDraft.findMany({
          where: { userId: user.id },
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * limit,
          take: limit,
          select: {
            id: true,
            subject: true,
            state: true,
            sentAt: true,
            createdAt: true,
            subscribersOnly: true,
            _count: { select: { sends: true } },
          },
        }),
      ])

      const counts = await fastify.prisma.newsletterSend.groupBy({
        by: ['draftId', 'state'],
        where: { draftId: { in: drafts.map((d) => d.id) } },
        _count: { _all: true },
      })
      const delivery = new Map<
        string,
        { queued: number; sent: number; failed: number; bounced: number }
      >()
      for (const row of counts) {
        const entry = delivery.get(row.draftId) ?? { queued: 0, sent: 0, failed: 0, bounced: 0 }
        if (row.state === 'QUEUED') entry.queued += row._count._all
        if (row.state === 'SENT') entry.sent += row._count._all
        if (row.state === 'FAILED') entry.failed += row._count._all
        if (row.state === 'BOUNCED') entry.bounced += row._count._all
        delivery.set(row.draftId, entry)
      }

      return reply.send({
        page,
        limit,
        total,
        drafts: drafts.map((d) => ({
          ...d,
          delivery: delivery.get(d.id) ?? { queued: 0, sent: 0, failed: 0, bounced: 0 },
        })),
      })
    },
  )

  // DELETE /api/me/newsletter/drafts/:draftId — remove a draft or past send
  fastify.delete(
    '/api/me/newsletter/drafts/:draftId',
    {
      preHandler: requireAuth,
      schema: { response: openApiNoContentResponse(), tags: ['newsletter'] },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const routeParams = parseRouteParams(DraftIdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { draftId } = routeParams

      const draft = await fastify.prisma.newsletterDraft.findFirst({
        where: { id: draftId, userId: user.id },
        select: { id: true, state: true },
      })
      if (!draft) return reply.status(404).send({ error: 'Draft not found' })
      if (draft.state === 'QUEUED') {
        return reply.status(409).send({ error: 'Wait for the send to finish before removing it' })
      }

      await fastify.prisma.newsletterDraft.delete({ where: { id: draft.id } })
      return reply.status(204).send()
    },
  )

  // POST /api/me/newsletter/send/:draftId — queue for delivery
  fastify.post(
    '/api/me/newsletter/send/:draftId',
    {
      ...handlerValidatedBody,
      schema: {
        body: openApiBody(NewsletterSendSchema, 'NewsletterSend'),
        response: openApiResponse(NewsletterSendQueuedSchema, 'NewsletterSendQueued'),
      },
      preHandler: requireAuth,
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const routeParams = parseRouteParams(DraftIdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { draftId } = routeParams
      const parsed = NewsletterSendSchema.safeParse(request.body ?? {})
      if (!parsed.success) return zodError(reply, parsed.error)
      const body = parsed.data

      const draft = await fastify.prisma.newsletterDraft.findFirst({
        where: { id: draftId, userId: user.id },
      })

      if (!draft) return reply.status(404).send({ error: 'Draft not found' })
      if (draft.state !== 'DRAFT') {
        return reply.status(409).send({ error: 'Draft already sent or queued' })
      }

      // Per-tier rate limiting: FREE=1/week, ARTIST=4/week, STUDIO=unlimited
      const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000)
      const sentThisWeek = await fastify.prisma.newsletterDraft.count({
        where: { userId: user.id, state: 'SENT', sentAt: { gte: weekAgo } },
      })

      const weeklyLimit = user.tier === 'STUDIO' ? Infinity : user.tier === 'ARTIST' ? 4 : 1
      if (sentThisWeek >= weeklyLimit) {
        return reply.status(429).send({
          error: `Weekly newsletter limit reached (${weeklyLimit} for your tier)`,
        })
      }

      let subscriberIds: string[]
      const fanAudience = body.audience === 'fans' || draft.subscribersOnly === true

      if (fanAudience) {
        if (!(await artistOffersFanNewsletter(fastify.prisma, user.id))) {
          return reply.status(400).send({
            error: 'Add FAN_NEWSLETTER to an active fan tier before sending fan-only mail',
          })
        }
        subscriberIds = await fanOnlyNewsletterSubscriberIds(fastify.prisma, user.id)
      } else {
        const subscribers = await fastify.prisma.newsletterSubscriber.findMany({
          where: { artistUserId: user.id, confirmedAt: { not: null }, unsubscribedAt: null },
          select: { id: true },
        })
        subscriberIds = subscribers.map((s) => s.id)
      }

      if (subscriberIds.length === 0) {
        return reply.status(400).send({
          error: fanAudience
            ? 'No confirmed fan subscribers on your list'
            : 'No confirmed subscribers to send to',
        })
      }

      // Create send rows in bulk and update draft state
      await fastify.prisma.$transaction([
        fastify.prisma.newsletterSend.createMany({
          data: subscriberIds.map((subscriberId) => ({
            draftId,
            subscriberId,
            state: 'QUEUED',
          })),
        }),
        fastify.prisma.newsletterDraft.update({
          where: { id: draftId },
          data: { state: 'QUEUED' },
        }),
      ])

      // Enqueue the dispatch job
      await mediaQueue.add('newsletter-dispatch', { draftId, userId: user.id })

      // Recorded here rather than on draft creation: a queued draft cannot be
      // withdrawn, while an unsent one may never go out.
      recordMentions(
        fastify.prisma,
        user.id,
        `${draft.subject}\n${draft.bodyMd}`,
        'NEWSLETTER',
        draftId,
      ).catch((e) => fastify.log.warn(e, 'mention record failed'))

      return reply.send({
        draftId,
        queued: subscriberIds.length,
        audience: fanAudience ? 'fans' : 'all',
      })
    },
  )

  // GET /api/me/newsletter/subscription/:username — is the logged-in viewer subscribed
  // to this artist's newsletter? Lets the channel page show a toggle instead of a form.
  fastify.get(
    '/api/me/newsletter/subscription/:username',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['newsletter'],
        response: openApiResponse(NewsletterMySubscriptionSchema, 'NewsletterMySubscription'),
      },
    },
    async (request, reply) => {
      const viewer = request.sessionUser!
      const routeParams = parseRouteParams(UsernameParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })

      const artist = await fastify.prisma.user.findUnique({
        where: { username: routeParams.username },
        select: { id: true },
      })
      if (!artist) return reply.status(404).send({ error: 'Artist not found' })

      const sub = await fastify.prisma.newsletterSubscriber.findUnique({
        where: { artistUserId_email: { artistUserId: artist.id, email: viewer.email } },
      })

      return reply.send({ subscribed: Boolean(sub?.confirmedAt && !sub.unsubscribedAt) })
    },
  )

  // POST /api/me/newsletter/subscription/:username — subscribe using the viewer's own,
  // already-verified account email. Skips the double opt-in email a stranger would need.
  fastify.post(
    '/api/me/newsletter/subscription/:username',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['newsletter'],
        response: openApiResponse(NewsletterMySubscriptionSchema, 'NewsletterMySubscription'),
      },
    },
    async (request, reply) => {
      const viewer = request.sessionUser!
      const routeParams = parseRouteParams(UsernameParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })

      // The shortcut past the confirmation email is only safe for an address
      // the account has proven it owns.
      if (!viewer.emailVerifiedAt) {
        return reply.status(403).send({
          error: 'Verify your email address before subscribing with it',
          code: 'email_not_verified',
        })
      }

      const artist = await fastify.prisma.user.findFirst({
        where: { username: routeParams.username, ...availableUserWhere },
        select: { id: true },
      })
      if (!artist) return reply.status(404).send({ error: 'Artist not found' })

      await fastify.prisma.newsletterSubscriber.upsert({
        where: { artistUserId_email: { artistUserId: artist.id, email: viewer.email } },
        create: {
          artistUserId: artist.id,
          email: viewer.email,
          confirmedAt: new Date(),
          unsubToken: nanoid(32),
        },
        update: { confirmedAt: new Date(), unsubscribedAt: null },
      })

      return reply.send({ subscribed: true })
    },
  )

  // DELETE /api/me/newsletter/subscription/:username — unsubscribe the logged-in viewer.
  fastify.delete(
    '/api/me/newsletter/subscription/:username',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['newsletter'],
        response: openApiResponse(NewsletterMySubscriptionSchema, 'NewsletterMySubscription'),
      },
    },
    async (request, reply) => {
      const viewer = request.sessionUser!
      const routeParams = parseRouteParams(UsernameParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })

      const artist = await fastify.prisma.user.findUnique({
        where: { username: routeParams.username },
        select: { id: true },
      })
      if (!artist) return reply.status(404).send({ error: 'Artist not found' })

      await fastify.prisma.newsletterSubscriber.updateMany({
        where: { artistUserId: artist.id, email: viewer.email },
        data: { unsubscribedAt: new Date() },
      })

      return reply.send({ subscribed: false })
    },
  )
}

export default newsletterMeRoutes
