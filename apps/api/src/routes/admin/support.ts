// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import type { Prisma } from '@tahti/db'
import {
  AdminSupportTicketCreateSchema,
  AdminSupportTicketDetailSchema,
  AdminSupportTicketListQuerySchema,
  AdminSupportTicketListSchema,
  AdminSupportTicketNoteBodySchema,
  AdminSupportTicketPatchSchema,
  TicketIdParamSchema,
  openApiBody,
  openApiResponse,
  openApiResponses,
  parseRouteParams,
} from '@tahti/shared'
import { requireBoard } from '../../plugins/auth.js'
import { userName } from '../../lib/safe-names.js'
import {
  notifyRequesterOfSupportReply,
  notifyRequesterOfSupportResolved,
} from '../../lib/support-reply-notice.js'

function mapTicketRow(ticket: {
  id: bigint
  subject: string
  category: string
  status: string
  artistId: string | null
  contactEmail: string | null
  assignedToId: string | null
  createdAt: Date
  updatedAt: Date
  artist: { username: string; displayName: string } | null
}) {
  return {
    id: ticket.id.toString(),
    subject: ticket.subject,
    category: ticket.category,
    status: ticket.status,
    artistId: ticket.artistId,
    artistUsername: ticket.artist?.username ?? null,
    artistDisplayName: ticket.artist ? userName(ticket.artist) : null,
    contactEmail: ticket.contactEmail,
    assignedToId: ticket.assignedToId,
    createdAt: ticket.createdAt,
    updatedAt: ticket.updatedAt,
  }
}

const adminSupportRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/admin/support/tickets',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        response: openApiResponse(AdminSupportTicketListSchema, 'AdminSupportTicketList'),
      },
    },
    async (request, reply) => {
      const parsed = AdminSupportTicketListQuerySchema.safeParse(request.query)
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message ?? 'Invalid query',
        })
      }
      const { page, limit, status, category, q, awaitingReply } = parsed.data
      const where: Prisma.SupportTicketWhereInput = {}
      if (status) where.status = status
      if (category) where.category = category
      if (q) {
        where.OR = [
          { subject: { contains: q, mode: 'insensitive' } },
          { message: { contains: q, mode: 'insensitive' } },
          { contactEmail: { contains: q, mode: 'insensitive' } },
          { artist: { username: { contains: q, mode: 'insensitive' } } },
          { artist: { displayName: { contains: q, mode: 'insensitive' } } },
        ]
      }

      const include = {
        artist: { select: { username: true, displayName: true } },
        notes: {
          where: { kind: 'MESSAGE' as const },
          orderBy: { createdAt: 'desc' as const },
          take: 1,
          select: { authorId: true },
        },
      }
      const isAwaitingReply = (row: {
        status: string
        artistId: string | null
        notes: Array<{ authorId: string | null }>
      }) => {
        const lastMessage = row.notes[0]
        const requesterWroteLast = lastMessage
          ? row.artistId !== null && lastMessage.authorId === row.artistId
          : true
        return row.status !== 'RESOLVED' && requesterWroteLast
      }

      // "Who wrote last" is not something the database can filter on cheaply,
      // so the waiting list is taken from the unresolved tickets (a short
      // list) and paged in memory.
      if (awaitingReply === 'true') {
        const unresolved = await fastify.prisma.supportTicket.findMany({
          where: { ...where, status: status ?? { not: 'RESOLVED' } },
          orderBy: { createdAt: 'desc' },
          include,
        })
        const waiting = unresolved.filter(isAwaitingReply)
        return reply.send({
          page,
          limit,
          total: waiting.length,
          tickets: waiting
            .slice((page - 1) * limit, page * limit)
            .map((row) => ({ ...mapTicketRow(row), awaitingReply: true })),
        })
      }

      const [total, rows] = await Promise.all([
        fastify.prisma.supportTicket.count({ where }),
        fastify.prisma.supportTicket.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * limit,
          take: limit,
          include,
        }),
      ])

      return reply.send({
        page,
        limit,
        total,
        tickets: rows.map((row) => ({ ...mapTicketRow(row), awaitingReply: isAwaitingReply(row) })),
      })
    },
  )

  fastify.post(
    '/api/admin/support/tickets',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        body: openApiBody(AdminSupportTicketCreateSchema, 'AdminSupportTicketCreate'),
        response: openApiResponses([
          { status: 201, schema: AdminSupportTicketDetailSchema, name: 'AdminSupportTicketDetail' },
        ]),
      },
    },
    async (request, reply) => {
      const parsed = AdminSupportTicketCreateSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message ?? 'Invalid request body',
        })
      }
      const body = parsed.data

      const ticket = await fastify.prisma.supportTicket.create({
        data: {
          artistId: body.artistId ?? null,
          contactEmail: body.contactEmail ?? null,
          subject: body.subject,
          message: body.message,
          category: body.category,
        },
        include: {
          artist: { select: { username: true, displayName: true } },
          notes: {
            orderBy: { createdAt: 'asc' },
            include: { author: { select: { username: true, displayName: true } } },
          },
        },
      })

      return reply.status(201).send({
        ...mapTicketRow(ticket),
        message: ticket.message,
        notes: ticket.notes.map((n) => ({
          id: n.id.toString(),
          body: n.body,
          kind: n.kind,
          authorId: n.authorId,
          authorDisplayName: n.author ? userName(n.author) : null,
          createdAt: n.createdAt,
        })),
      })
    },
  )

  fastify.get(
    '/api/admin/support/tickets/:id',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        response: openApiResponse(AdminSupportTicketDetailSchema, 'AdminSupportTicketDetail'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(TicketIdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id } = routeParams

      const ticket = await fastify.prisma.supportTicket.findUnique({
        where: { id },
        include: {
          artist: { select: { username: true, displayName: true } },
          notes: {
            orderBy: { createdAt: 'asc' },
            include: { author: { select: { username: true, displayName: true } } },
          },
        },
      })
      if (!ticket) return reply.status(404).send({ error: 'Ticket not found' })

      return reply.send({
        ...mapTicketRow(ticket),
        message: ticket.message,
        notes: ticket.notes.map((n) => ({
          id: n.id.toString(),
          body: n.body,
          kind: n.kind,
          authorId: n.authorId,
          authorDisplayName: n.author ? userName(n.author) : null,
          createdAt: n.createdAt,
        })),
      })
    },
  )

  fastify.patch(
    '/api/admin/support/tickets/:id',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        body: openApiBody(AdminSupportTicketPatchSchema, 'AdminSupportTicketPatch'),
        response: openApiResponse(AdminSupportTicketDetailSchema, 'AdminSupportTicketDetail'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(TicketIdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id } = routeParams

      const parsed = AdminSupportTicketPatchSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message ?? 'Invalid request body',
        })
      }

      const existing = await fastify.prisma.supportTicket.findUnique({ where: { id } })
      if (!existing) return reply.status(404).send({ error: 'Ticket not found' })

      const actor = request.sessionUser!
      const statusChanged =
        parsed.data.status !== undefined && parsed.data.status !== existing.status

      await fastify.prisma.supportTicket.update({
        where: { id },
        data: parsed.data,
      })

      // Every status transition gets its own timeline row alongside replies,
      // so the ticket's activity trail shows more than just current state.
      if (statusChanged) {
        await fastify.prisma.supportTicketNote.create({
          data: {
            ticketId: id,
            kind: 'STATUS_CHANGE',
            body: `Status changed from ${existing.status} to ${parsed.data.status}`,
            authorId: actor.id,
          },
        })
        if (parsed.data.status === 'RESOLVED') {
          await notifyRequesterOfSupportResolved(fastify.prisma, id, actor.id, fastify.log)
        }
      }

      const ticket = await fastify.prisma.supportTicket.findUnique({
        where: { id },
        include: {
          artist: { select: { username: true, displayName: true } },
          notes: {
            orderBy: { createdAt: 'asc' },
            include: { author: { select: { username: true, displayName: true } } },
          },
        },
      })

      return reply.send({
        ...mapTicketRow(ticket!),
        message: ticket!.message,
        notes: ticket!.notes.map((n) => ({
          id: n.id.toString(),
          body: n.body,
          kind: n.kind,
          authorId: n.authorId,
          authorDisplayName: n.author ? userName(n.author) : null,
          createdAt: n.createdAt,
        })),
      })
    },
  )

  fastify.post(
    '/api/admin/support/tickets/:id/notes',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        body: openApiBody(AdminSupportTicketNoteBodySchema, 'AdminSupportTicketNoteBody'),
        response: openApiResponse(AdminSupportTicketDetailSchema, 'AdminSupportTicketDetail'),
      },
    },
    async (request, reply) => {
      const actor = request.sessionUser!
      const routeParams = parseRouteParams(TicketIdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id } = routeParams

      const parsed = AdminSupportTicketNoteBodySchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message ?? 'Invalid request body',
        })
      }

      const existing = await fastify.prisma.supportTicket.findUnique({ where: { id } })
      if (!existing) return reply.status(404).send({ error: 'Ticket not found' })

      await fastify.prisma.supportTicketNote.create({
        data: {
          ticketId: id,
          body: parsed.data.body,
          authorId: actor.id,
        },
      })
      await notifyRequesterOfSupportReply(
        fastify.prisma,
        id,
        { body: parsed.data.body, authorId: actor.id },
        fastify.log,
      )

      const ticket = await fastify.prisma.supportTicket.findUnique({
        where: { id },
        include: {
          artist: { select: { username: true, displayName: true } },
          notes: {
            orderBy: { createdAt: 'asc' },
            include: { author: { select: { username: true, displayName: true } } },
          },
        },
      })

      return reply.send({
        ...mapTicketRow(ticket!),
        message: ticket!.message,
        notes: ticket!.notes.map((n) => ({
          id: n.id.toString(),
          body: n.body,
          kind: n.kind,
          authorId: n.authorId,
          authorDisplayName: n.author ? userName(n.author) : null,
          createdAt: n.createdAt,
        })),
      })
    },
  )
}

export default adminSupportRoutes
