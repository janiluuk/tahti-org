// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { availableUserWhere, type Prisma } from '@tahti/db'
import {
  CommentInboxQuerySchema,
  CommentInboxSchema,
  openApiNoContentResponse,
  openApiResponse,
} from '@tahti/shared'
import { requireAuth } from '../../plugins/auth.js'
import { userName } from '../../lib/safe-names.js'

const AUTHOR = { select: { username: true, displayName: true, avatarUrl: true } } as const

/** Studio → Comments: what other people wrote on the artist's tracks,
 * channel and events, unanswered questions first, with the replies. */
const meCommentInboxRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/me/comments/inbox',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['comments'],
        response: openApiResponse(CommentInboxSchema, 'CommentInbox'),
      },
    },
    async (request, reply) => {
      const parsed = CommentInboxQuerySchema.safeParse(request.query)
      if (!parsed.success) return reply.status(400).send({ error: 'Invalid query' })
      const me = request.sessionUser!
      const [channel, account] = await Promise.all([
        fastify.prisma.channel.findUnique({
          where: { userId: me.id },
          select: { id: true, slug: true },
        }),
        fastify.prisma.user.findUnique({
          where: { id: me.id },
          select: { commentsInboxSeenAt: true },
        }),
      ])
      const seenAt = account?.commentsInboxSeenAt ?? null
      const targets: Prisma.CommentWhereInput[] = [{ event: { userId: me.id } }]
      if (channel) targets.push({ sound: { channelId: channel.id } }, { channelId: channel.id })
      const base: Prisma.CommentWhereInput = {
        parentId: null,
        authorId: { not: me.id },
        author: { ...availableUserWhere, blocksReceived: { none: { blockerUserId: me.id } } },
        OR: targets,
      }
      const unanswered: Prisma.CommentWhereInput = { replies: { none: { authorId: me.id } } }
      const where: Prisma.CommentWhereInput =
        parsed.data.filter === 'questions'
          ? { ...base, isQuestion: true }
          : parsed.data.filter === 'unanswered'
            ? { ...base, ...unanswered }
            : base

      const [rows, unreadCount, unansweredQuestionCount] = await Promise.all([
        fastify.prisma.comment.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          take: parsed.data.limit,
          select: {
            id: true,
            body: true,
            createdAt: true,
            isQuestion: true,
            soundId: true,
            eventId: true,
            author: AUTHOR,
            sound: { select: { title: true } },
            event: { select: { title: true } },
            replies: {
              orderBy: { createdAt: 'asc' },
              where: { author: availableUserWhere },
              select: {
                id: true,
                body: true,
                createdAt: true,
                parentId: true,
                authorId: true,
                author: AUTHOR,
              },
            },
          },
        }),
        fastify.prisma.comment.count({
          where: seenAt ? { ...base, createdAt: { gt: seenAt } } : base,
        }),
        fastify.prisma.comment.count({ where: { ...base, ...unanswered, isQuestion: true } }),
      ])

      const items = rows.map((row) => {
        const answered = row.replies.some((r) => r.authorId === me.id)
        const target = row.soundId
          ? {
              kind: 'track' as const,
              id: row.soundId,
              title: row.sound?.title ?? '',
              url: `/t/${row.soundId}`,
            }
          : row.eventId
            ? {
                kind: 'event' as const,
                id: row.eventId,
                title: row.event?.title ?? '',
                url: `/events/${row.eventId}`,
              }
            : {
                kind: 'channel' as const,
                id: channel?.slug ?? '',
                title: userName(me),
                url: `/c/${channel?.slug ?? ''}`,
              }
        return {
          id: row.id,
          body: row.body,
          createdAt: row.createdAt,
          isQuestion: row.isQuestion,
          answered,
          unread: !seenAt || row.createdAt > seenAt,
          authorUsername: row.author.username,
          authorDisplayName: userName(row.author),
          authorAvatarUrl: row.author.avatarUrl,
          target,
          replies: row.replies.map((r) => ({
            id: r.id,
            body: r.body,
            createdAt: r.createdAt,
            parentId: r.parentId,
            authorUsername: r.author.username,
            authorDisplayName: userName(r.author),
            authorAvatarUrl: r.author.avatarUrl,
          })),
        }
      })
      const waiting = (item: (typeof items)[number]) => (item.isQuestion && !item.answered ? 0 : 1)
      items.sort((a, b) => waiting(a) - waiting(b))

      return reply.send({ items, unreadCount, unansweredQuestionCount })
    },
  )

  fastify.post(
    '/api/me/comments/inbox/seen',
    {
      preHandler: requireAuth,
      schema: { tags: ['comments'], response: openApiNoContentResponse() },
    },
    async (request, reply) => {
      await fastify.prisma.user.update({
        where: { id: request.sessionUser!.id },
        data: { commentsInboxSeenAt: new Date() },
      })
      return reply.status(204).send()
    },
  )
}

export default meCommentInboxRoutes
