// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import {
  AdminMailMessageDetailSchema,
  AdminMailMessageListQuerySchema,
  AdminMailMessageListSchema,
  AdminMailReplyBodySchema,
  AdminMailStatusSchema,
  AdminMailUidParamSchema,
  SUPPORT_MAIL_ALIASES,
  openApiBody,
  openApiResponse,
  parseRouteParams,
} from '@tahti/shared'
import { requireBoard } from '../../plugins/auth.js'
import { config } from '../../config.js'
import { sendMail } from '../../lib/email.js'
import {
  getSupportMail,
  listSupportMail,
  markSupportMailSeen,
  supportImapConfigured,
  supportImapStatus,
} from '../../lib/support-imap.js'

function replyFromHeader(): string {
  const inbox = config.email.supportInbox
  return `Tahti Support <${inbox}>`
}

function extractAddress(fromHeader: string): string | null {
  const match = /<([^>]+)>/.exec(fromHeader)
  if (match?.[1]) return match[1].trim()
  const bare = fromHeader.trim()
  return bare.includes('@') ? bare : null
}

const adminMailRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/admin/mail/status',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        description: 'Shared support mailbox status for the admin panel',
        response: openApiResponse(AdminMailStatusSchema, 'AdminMailStatus'),
      },
    },
    async (_request, reply) => {
      const configured = supportImapConfigured()
      let unseen = 0
      let total = 0
      if (configured) {
        try {
          const status = await supportImapStatus()
          unseen = status.unseen
          total = status.total
        } catch (err) {
          fastify.log.warn({ err }, '[admin/mail] IMAP status failed')
        }
      }
      return reply.send({
        configured,
        replyFrom: config.email.supportInbox,
        aliases: [...SUPPORT_MAIL_ALIASES],
        unseen,
        total,
      })
    },
  )

  fastify.get(
    '/api/admin/mail/messages',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        description: 'List messages in the shared support mailbox',
        response: openApiResponse(AdminMailMessageListSchema, 'AdminMailMessageList'),
      },
    },
    async (request, reply) => {
      const parsed = AdminMailMessageListQuerySchema.safeParse(request.query)
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Invalid query', details: parsed.error.flatten() })
      }
      if (!supportImapConfigured()) {
        return reply.send({ configured: false, messages: [], total: 0 })
      }
      try {
        const page = await listSupportMail(parsed.data)
        return reply.send({ configured: true, ...page })
      } catch (err) {
        fastify.log.error({ err }, '[admin/mail] list failed')
        return reply.status(502).send({ error: 'Could not reach the support mailbox' })
      }
    },
  )

  fastify.get(
    '/api/admin/mail/messages/:uid',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        description: 'Read one message from the shared support mailbox',
        response: openApiResponse(AdminMailMessageDetailSchema, 'AdminMailMessageDetail'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(AdminMailUidParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      if (!supportImapConfigured()) {
        return reply.status(503).send({ error: 'Support mailbox is not configured' })
      }
      try {
        const message = await getSupportMail(routeParams.uid)
        if (!message) return reply.status(404).send({ error: 'Message not found' })
        if (!message.seen) {
          try {
            await markSupportMailSeen(routeParams.uid)
            message.seen = true
          } catch (err) {
            fastify.log.warn({ err, uid: routeParams.uid }, '[admin/mail] mark seen failed')
          }
        }
        return reply.send(message)
      } catch (err) {
        fastify.log.error({ err }, '[admin/mail] get failed')
        return reply.status(502).send({ error: 'Could not reach the support mailbox' })
      }
    },
  )

  fastify.post(
    '/api/admin/mail/messages/:uid/reply',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        description: 'Reply to a support mailbox message as support@tahti.live',
        body: openApiBody(AdminMailReplyBodySchema, 'AdminMailReplyBody'),
        response: openApiResponse(AdminMailMessageDetailSchema, 'AdminMailMessageDetail'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(AdminMailUidParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const body = AdminMailReplyBodySchema.safeParse(request.body)
      if (!body.success) {
        return reply.status(400).send({ error: 'Invalid body', details: body.error.flatten() })
      }
      if (!supportImapConfigured()) {
        return reply.status(503).send({ error: 'Support mailbox is not configured' })
      }

      let original
      try {
        original = await getSupportMail(routeParams.uid)
      } catch (err) {
        fastify.log.error({ err }, '[admin/mail] get before reply failed')
        return reply.status(502).send({ error: 'Could not reach the support mailbox' })
      }
      if (!original) return reply.status(404).send({ error: 'Message not found' })

      const to = extractAddress(original.from)
      if (!to) {
        return reply.status(400).send({ error: 'Original message has no reply address' })
      }

      const subject =
        body.data.subject ??
        (original.subject.toLowerCase().startsWith('re:')
          ? original.subject
          : `Re: ${original.subject}`)

      try {
        await sendMail({
          to,
          subject,
          text: body.data.body,
          from: replyFromHeader(),
          replyTo: config.email.supportInbox,
          headers: original.messageId
            ? {
                'In-Reply-To': original.messageId,
                References: original.messageId,
              }
            : undefined,
        })
      } catch (err) {
        fastify.log.error({ err }, '[admin/mail] reply send failed')
        return reply.status(502).send({ error: 'Could not send the reply' })
      }

      try {
        await markSupportMailSeen(routeParams.uid)
      } catch (err) {
        fastify.log.warn({ err, uid: routeParams.uid }, '[admin/mail] mark seen after reply failed')
      }

      return reply.send({ ...original, seen: true })
    },
  )
}

export default adminMailRoutes
