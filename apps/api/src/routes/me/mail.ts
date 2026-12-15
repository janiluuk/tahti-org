// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync, FastifyReply } from 'fastify'
import {
  AdminMailUidParamSchema,
  PersonalMailListQuerySchema,
  PersonalMailListSchema,
  PersonalMailMessageQuerySchema,
  PersonalMailMessageSchema,
  PersonalMailReplyBodySchema,
  PersonalMailSendBodySchema,
  PersonalMailSentSchema,
  PersonalMailStatusSchema,
  type PersonalMailStatus,
  openApiBody,
  openApiResponse,
  parseRouteParams,
} from '@tahti/shared'
import type { User } from '@tahti/db'
import { requireAuth } from '../../plugins/auth.js'
import {
  PersonalMailError,
  extractAddress,
  listPersonalMail,
  personalMailAddress,
  personalMailAvailable,
  personalMailBlock,
  personalMailCounts,
  provisionPersonalMailbox,
  readPersonalMail,
  sendPersonalMail,
} from '../../lib/personal-mail.js'
import { userName } from '../../lib/safe-names.js'

const meMailRoutes: FastifyPluginAsync = async (fastify) => {
  async function mailUser(user: User) {
    const channel = await fastify.prisma.channel.findUnique({
      where: { userId: user.id },
      select: { id: true },
    })
    return { ...user, hasChannel: Boolean(channel) }
  }

  function activeMailbox(user: User, reply: FastifyReply) {
    if (!user.personalMailAt || !user.personalMailPassEnc || !personalMailAvailable()) {
      void reply.status(404).send({ error: 'No Tahti mailbox' })
      return null
    }
    return { address: personalMailAddress(user.username), passEnc: user.personalMailPassEnc }
  }

  function mailboxDown(reply: FastifyReply, err: unknown, what: string) {
    fastify.log.error({ err }, `[me/mail] ${what} failed`)
    return reply.status(502).send({ error: 'Could not reach your mailbox' })
  }

  fastify.get(
    '/api/me/mail',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['me'],
        description: 'Whether username@tahti.live can be or is activated, with inbox counts',
        response: openApiResponse(PersonalMailStatusSchema, 'PersonalMailStatus'),
      },
    },
    async (request, reply) => {
      const user = await mailUser(request.sessionUser!)
      const available = personalMailAvailable()
      const active = Boolean(user.personalMailAt && user.personalMailPassEnc)
      const blocked = active
        ? null
        : (personalMailBlock(user) ?? (available ? null : 'unavailable'))
      const status: PersonalMailStatus = {
        available,
        eligible: active || personalMailBlock(user) === null,
        blocked,
        address: personalMailAddress(user.username),
        active,
        activatedAt: user.personalMailAt?.toISOString() ?? null,
        unseen: 0,
        total: 0,
      }
      if (active && available) {
        try {
          Object.assign(status, await personalMailCounts(status.address, user.personalMailPassEnc!))
        } catch (err) {
          fastify.log.warn({ err }, '[me/mail] counts failed')
        }
      }
      return reply.send(status)
    },
  )

  fastify.post(
    '/api/me/mail/activate',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['me'],
        description: 'Create the username@tahti.live mailbox for an artist or board member',
        response: openApiResponse(PersonalMailStatusSchema, 'PersonalMailStatus'),
      },
    },
    async (request, reply) => {
      const user = await mailUser(request.sessionUser!)
      const address = personalMailAddress(user.username)
      if (user.personalMailAt && user.personalMailPassEnc) {
        return reply.status(409).send({ error: 'Mailbox is already active' })
      }
      const blocked = personalMailBlock(user)
      if (blocked) return reply.status(403).send({ error: 'Not eligible', reason: blocked })
      if (!personalMailAvailable()) {
        return reply.status(503).send({ error: 'Tahti mail is not available yet' })
      }
      let passEnc: string
      try {
        passEnc = await provisionPersonalMailbox(address)
      } catch (err) {
        if (err instanceof PersonalMailError && err.code === 'exists') {
          return reply
            .status(409)
            .send({ error: 'That address is already taken', reason: 'reserved-name' })
        }
        return mailboxDown(reply, err, 'activate')
      }
      const updated = await fastify.prisma.user.update({
        where: { id: user.id },
        data: { personalMailAt: new Date(), personalMailPassEnc: passEnc },
      })
      return reply.send({
        available: true,
        eligible: true,
        blocked: null,
        address,
        active: true,
        activatedAt: updated.personalMailAt!.toISOString(),
        unseen: 0,
        total: 0,
      } satisfies PersonalMailStatus)
    },
  )

  fastify.get(
    '/api/me/mail/messages',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['me'],
        response: openApiResponse(PersonalMailListSchema, 'PersonalMailList'),
      },
    },
    async (request, reply) => {
      const query = PersonalMailListQuerySchema.safeParse(request.query)
      if (!query.success) return reply.status(400).send({ error: 'Invalid query' })
      const box = activeMailbox(request.sessionUser!, reply)
      if (!box) return reply
      try {
        return reply.send(await listPersonalMail(box.address, box.passEnc, query.data))
      } catch (err) {
        return mailboxDown(reply, err, 'list')
      }
    },
  )

  fastify.get(
    '/api/me/mail/messages/:uid',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['me'],
        response: openApiResponse(PersonalMailMessageSchema, 'PersonalMailMessage'),
      },
    },
    async (request, reply) => {
      const params = parseRouteParams(AdminMailUidParamSchema, request.params)
      if (!params) return reply.status(400).send({ error: 'Invalid path parameters' })
      const query = PersonalMailMessageQuerySchema.safeParse(request.query)
      if (!query.success) return reply.status(400).send({ error: 'Invalid query' })
      const box = activeMailbox(request.sessionUser!, reply)
      if (!box) return reply
      try {
        const message = await readPersonalMail(
          box.address,
          box.passEnc,
          query.data.folder,
          params.uid,
        )
        if (!message) return reply.status(404).send({ error: 'Message not found' })
        return reply.send(message)
      } catch (err) {
        return mailboxDown(reply, err, 'read')
      }
    },
  )

  async function send(
    reply: FastifyReply,
    user: User,
    box: { address: string; passEnc: string },
    mail: { to: string; subject: string; text: string; inReplyTo?: string | null },
  ) {
    try {
      await sendPersonalMail({ ...box, fromName: userName(user), ...mail })
    } catch (err) {
      if (err instanceof PersonalMailError && err.code === 'limit') {
        return reply.status(429).send({ error: 'Daily sending limit reached' })
      }
      return mailboxDown(reply, err, 'send')
    }
    return reply.send({ ok: true as const })
  }

  fastify.post(
    '/api/me/mail/messages/:uid/reply',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['me'],
        body: openApiBody(PersonalMailReplyBodySchema, 'PersonalMailReplyBody'),
        response: openApiResponse(PersonalMailSentSchema, 'PersonalMailSent'),
      },
    },
    async (request, reply) => {
      const params = parseRouteParams(AdminMailUidParamSchema, request.params)
      if (!params) return reply.status(400).send({ error: 'Invalid path parameters' })
      const body = PersonalMailReplyBodySchema.safeParse(request.body)
      if (!body.success) return reply.status(400).send({ error: 'Invalid body' })
      const user = request.sessionUser!
      const box = activeMailbox(user, reply)
      if (!box) return reply
      let original
      try {
        original = await readPersonalMail(box.address, box.passEnc, 'inbox', params.uid)
      } catch (err) {
        return mailboxDown(reply, err, 'read before reply')
      }
      if (!original) return reply.status(404).send({ error: 'Message not found' })
      const to = extractAddress(original.from)
      if (!to) return reply.status(400).send({ error: 'Original message has no reply address' })
      const subject = /^re:/i.test(original.subject) ? original.subject : `Re: ${original.subject}`
      return send(reply, user, box, {
        to,
        subject,
        text: body.data.body,
        inReplyTo: original.messageId,
      })
    },
  )

  fastify.post(
    '/api/me/mail/messages',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['me'],
        body: openApiBody(PersonalMailSendBodySchema, 'PersonalMailSendBody'),
        response: openApiResponse(PersonalMailSentSchema, 'PersonalMailSent'),
      },
    },
    async (request, reply) => {
      const body = PersonalMailSendBodySchema.safeParse(request.body)
      if (!body.success) return reply.status(400).send({ error: 'Invalid body' })
      const user = request.sessionUser!
      const box = activeMailbox(user, reply)
      if (!box) return reply
      return send(reply, user, box, {
        to: body.data.to,
        subject: body.data.subject,
        text: body.data.body,
      })
    },
  )
}

export default meMailRoutes
