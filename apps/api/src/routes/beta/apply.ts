// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { notifyBoardOfSupportTicket } from '@tahti/db'
import {
  BetaApplyResponseSchema,
  BetaApplySchema,
  openApiBody,
  openApiResponse,
} from '@tahti/shared'
import { sendBetaApplicationEmail } from '../../lib/email.js'
import { applyPublicFormCors } from '../../lib/public-cors.js'

/** Public beta application form — emails support@tahti.live and opens admin ticket. */
const betaApplyRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.options('/api/beta/apply', async (request, reply) => {
    applyPublicFormCors(request, reply)
    reply.header('Access-Control-Allow-Methods', 'POST, OPTIONS')
    reply.header('Access-Control-Allow-Headers', 'Content-Type')
    return reply.status(204).send()
  })

  fastify.post(
    '/api/beta/apply',
    {
      schema: {
        tags: ['support'],
        description: 'Submit a private beta application (public, rate-limited)',
        body: openApiBody(BetaApplySchema, 'BetaApply'),
        response: openApiResponse(BetaApplyResponseSchema, 'BetaApplyResponse'),
      },
    },
    async (request, reply) => {
      applyPublicFormCors(request, reply)

      const parsed = BetaApplySchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message ?? 'Invalid request body',
        })
      }

      const data = parsed.data
      const origin = request.headers.origin ?? ''
      const uiLocale =
        data.uiLocale ??
        (/^\s*fi\b/i.test(String(request.headers['accept-language'] ?? '')) ? 'fi' : null)
      const source: 'website' | 'app' =
        origin.includes('app.tahti.live') ||
        origin.startsWith('http://localhost:3000') ||
        origin.startsWith('http://127.0.0.1:3000')
          ? 'app'
          : 'website'

      const messageParts = [data.message?.trim()].filter(Boolean)
      if (data.links?.trim()) {
        messageParts.unshift(`Music links: ${data.links.trim()}`)
      }
      const ticketMessage = messageParts.join('\n\n') || '(No additional message)'

      let applicationId: string | undefined
      try {
        const approved = await fastify.prisma.betaApplication.findFirst({
          where: { email: data.email, status: 'APPROVED' },
          select: { id: true },
        })
        if (!approved) {
          const pending = await fastify.prisma.betaApplication.findFirst({
            where: { email: data.email, status: 'PENDING' },
          })
          if (pending) {
            const updated = await fastify.prisma.betaApplication.update({
              where: { id: pending.id },
              data: {
                name: data.name,
                artistType: data.artistType,
                links: data.links?.trim() || null,
                message: data.message?.trim() || null,
                source,
                ...(uiLocale ? { uiLocale } : {}),
              },
            })
            applicationId = updated.id
          } else {
            const created = await fastify.prisma.betaApplication.create({
              data: {
                name: data.name,
                email: data.email,
                artistType: data.artistType,
                links: data.links?.trim() || null,
                message: data.message?.trim() || null,
                source,
                uiLocale,
              },
            })
            applicationId = created.id
          }
        }
      } catch (err) {
        fastify.log.error({ err }, 'beta apply record failed')
      }

      let ticketId: string | undefined
      try {
        const ticket = await fastify.prisma.supportTicket.create({
          data: {
            contactEmail: data.email,
            subject: `Beta application: ${data.name}`,
            message: [
              `Artist type: ${data.artistType}`,
              data.links?.trim() ? `Links: ${data.links.trim()}` : null,
              '',
              ticketMessage,
            ]
              .filter((line) => line !== null)
              .join('\n'),
            category: 'OTHER',
          },
        })
        ticketId = ticket.id.toString()
        await notifyBoardOfSupportTicket(fastify.prisma, { subject: ticket.subject }, 'new').catch(
          (err: unknown) => fastify.log.warn({ err }, 'beta apply board notice failed'),
        )
      } catch (err) {
        fastify.log.error({ err }, 'beta apply ticket create failed')
      }

      let emailSent = false
      try {
        await sendBetaApplicationEmail({ ...data, source })
        emailSent = true
      } catch (err) {
        fastify.log.error({ err }, 'beta apply email failed')
      }

      if (!emailSent && !ticketId && !applicationId) {
        return reply.status(503).send({ error: 'Could not send application — try again later' })
      }

      if (!emailSent) {
        fastify.log.warn(
          { ticketId, applicationId },
          'beta apply saved but notification email failed',
        )
      }

      return reply.status(201).send({ ok: true as const, ticketId, applicationId })
    },
  )
}

export default betaApplyRoutes
