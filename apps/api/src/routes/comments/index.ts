// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { availableUserWhere, notifyArtistOfNewComment, type PrismaClient } from '@tahti/db'
import {
  CommentBodySchema,
  CommentItemSchema,
  CommentsListSchema,
  IdParamSchema,
  SlugParamSchema,
  openApiNoContentResponse,
  openApiBody,
  openApiResponse,
  openApiResponses,
  parseRouteParams,
} from '@tahti/shared'
import { requireAuth } from '../../plugins/auth.js'
import { notifyOfBoardRemoval } from '../../lib/board-removal-notice.js'
import {
  shareKeyFromQuery,
  resolveSoundShare,
  recordSoundShareAccess,
  soundShareGrantsAccess,
} from '../../lib/sound-share-access.js'
import { eventVisibilityWhere } from '../../lib/artist-event.js'
import { notifyCommentReply, replyParent } from '../../lib/comment-thread.js'
import { userName } from '../../lib/safe-names.js'
import { isBlockedEitherWay } from '../../lib/user-blocks.js'

// A block between the artist and the commenter closes comments for that
// person. The wording does not say a block is the reason.
const BLOCKED_COMMENT_BODY = { error: 'You cannot comment here' }

function zodError(
  reply: { status: (n: number) => { send: (b: unknown) => unknown } },
  err: { issues: Array<{ message?: string }> },
) {
  return reply.status(400).send({ error: err.issues[0]?.message ?? 'Invalid request body' })
}

const COMMENTS_LIMIT = 200

/** The newest comments, oldest first, without those of deleted or suspended accounts. */
async function listComments(
  prisma: PrismaClient,
  where: { soundId: string } | { channelId: string } | { eventId: string },
  ownerUserId: string,
) {
  const newest = await prisma.comment.findMany({
    // Also without what an account the owner has blocked wrote earlier.
    where: {
      ...where,
      author: { ...availableUserWhere, blocksReceived: { none: { blockerUserId: ownerUserId } } },
    },
    orderBy: { createdAt: 'desc' },
    take: COMMENTS_LIMIT,
    select: {
      id: true,
      body: true,
      createdAt: true,
      parentId: true,
      isQuestion: true,
      author: { select: { username: true, displayName: true, avatarUrl: true } },
    },
  })
  return newest.reverse().map((c) => ({
    id: c.id,
    body: c.body,
    createdAt: c.createdAt,
    parentId: c.parentId,
    isQuestion: c.isQuestion,
    authorUsername: c.author.username,
    authorDisplayName: userName(c.author),
    authorAvatarUrl: c.author.avatarUrl,
  }))
}

function commenterOf(user: { id: string; username: string; displayName: string }) {
  return {
    id: user.id,
    username: user.username,
    displayName: userName(user),
  }
}

const commentsRoutes: FastifyPluginAsync = async (fastify) => {
  // GET /api/comments/track/:id
  fastify.get(
    '/api/comments/track/:id',
    {
      schema: {
        tags: ['comments'],
        summary: 'List comments on a track',
        description:
          'Newest comments on a public track, or a keyed share (`?key=`). Includes `commentsEnabled`.',
        response: openApiResponse(CommentsListSchema, 'CommentsList'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })

      const item = await fastify.prisma.sound.findUnique({
        where: { id: routeParams.id },
        select: { commentsEnabled: true, isPublic: true, channel: { select: { userId: true } } },
      })
      const share = await resolveSoundShare(
        fastify.prisma,
        routeParams.id,
        shareKeyFromQuery(request.query),
        request.sessionUser?.username ?? null,
      )
      const visible = item?.isPublic || Boolean(item && share)
      if (share) {
        void recordSoundShareAccess(fastify.prisma, {
          shareId: share.id,
          soundId: routeParams.id,
          ownerId: share.ownerId,
          actorId: request.sessionUser?.id ?? null,
          surface: 'comments',
          permission: 'READ',
        })
      }
      if (!item || !visible) return reply.status(404).send({ error: 'Track not found' })

      const comments = await listComments(
        fastify.prisma,
        { soundId: routeParams.id },
        item.channel.userId,
      )
      return reply.send({ comments, commentsEnabled: item.commentsEnabled })
    },
  )

  // POST /api/comments/track/:id { body }
  fastify.post(
    '/api/comments/track/:id',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['comments'],
        summary: 'Post a comment on a track',
        description:
          'Answers 201. JSON body is validated in the handler, not by Fastify AJV. Keyed share access uses `?key=`.',
        body: openApiBody(CommentBodySchema, 'CommentBody'),
        response: openApiResponses([
          { status: 201, schema: CommentItemSchema, name: 'CommentItem' },
        ]),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const parsed = CommentBodySchema.safeParse(request.body)
      if (!parsed.success) return zodError(reply, parsed.error)

      const item = await fastify.prisma.sound.findUnique({
        where: { id: routeParams.id },
        select: {
          commentsEnabled: true,
          isPublic: true,
          title: true,
          channel: { select: { slug: true, userId: true } },
        },
      })
      const visible =
        item?.isPublic ||
        (item &&
          (await soundShareGrantsAccess(
            fastify.prisma,
            routeParams.id,
            shareKeyFromQuery(request.query),
            request.sessionUser!.username,
          )))
      if (!item || !visible) return reply.status(404).send({ error: 'Track not found' })
      if (!item.commentsEnabled) {
        return reply.status(403).send({ error: 'Comments are off for this track' })
      }
      if (await isBlockedEitherWay(fastify.prisma, item.channel.userId, request.sessionUser!.id)) {
        return reply.status(403).send(BLOCKED_COMMENT_BODY)
      }

      const thread = await replyParent(fastify.prisma, parsed.data.parentId, {
        soundId: routeParams.id,
      })
      if (!thread.ok)
        return reply.status(400).send({ error: 'You can only reply to a comment here' })

      const comment = await fastify.prisma.comment.create({
        data: {
          body: parsed.data.body,
          authorId: request.sessionUser!.id,
          soundId: routeParams.id,
          parentId: thread.parent?.id ?? null,
          isQuestion: !thread.parent && (parsed.data.isQuestion ?? false),
        },
        select: {
          id: true,
          body: true,
          createdAt: true,
          parentId: true,
          isQuestion: true,
          author: { select: { username: true, displayName: true, avatarUrl: true } },
        },
      })
      if (thread.parent) {
        await notifyCommentReply(
          fastify.prisma,
          thread.parent.authorId,
          request.sessionUser!,
          comment.body,
          `/t/${routeParams.id}`,
        ).catch((err: unknown) => fastify.log.warn({ err }, 'comment reply notification failed'))
      }

      await notifyArtistOfNewComment(
        fastify.prisma,
        item.channel.userId,
        commenterOf(request.sessionUser!),
        comment,
        { channelSlug: item.channel.slug, item: { id: routeParams.id, title: item.title } },
      ).catch((err: unknown) => fastify.log.warn({ err }, 'comment notification failed'))

      return reply.status(201).send({
        id: comment.id,
        body: comment.body,
        createdAt: comment.createdAt,
        authorUsername: comment.author.username,
        authorDisplayName: userName(comment.author),
        authorAvatarUrl: comment.author.avatarUrl,
        parentId: comment.parentId,
        isQuestion: comment.isQuestion,
      })
    },
  )

  // GET /api/comments/channel/:slug
  fastify.get(
    '/api/comments/channel/:slug',
    {
      schema: {
        tags: ['comments'],
        summary: 'List comments on a channel',
        description: 'Newest comments on the public channel page. Includes `commentsEnabled`.',
        response: openApiResponse(CommentsListSchema, 'CommentsList'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })

      const channel = await fastify.prisma.channel.findUnique({
        where: { slug: routeParams.slug },
        select: { id: true, commentsEnabled: true, userId: true },
      })
      if (!channel) return reply.status(404).send({ error: 'Channel not found' })

      const comments = await listComments(fastify.prisma, { channelId: channel.id }, channel.userId)
      return reply.send({ comments, commentsEnabled: channel.commentsEnabled })
    },
  )

  // POST /api/comments/channel/:slug { body }
  fastify.post(
    '/api/comments/channel/:slug',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['comments'],
        summary: 'Post a comment on a channel',
        description: 'Answers 201. JSON body is validated in the handler, not by Fastify AJV.',
        body: openApiBody(CommentBodySchema, 'CommentBody'),
        response: openApiResponses([
          { status: 201, schema: CommentItemSchema, name: 'CommentItem' },
        ]),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const parsed = CommentBodySchema.safeParse(request.body)
      if (!parsed.success) return zodError(reply, parsed.error)

      const channel = await fastify.prisma.channel.findUnique({
        where: { slug: routeParams.slug },
        select: { id: true, commentsEnabled: true, userId: true },
      })
      if (!channel) return reply.status(404).send({ error: 'Channel not found' })
      if (!channel.commentsEnabled) {
        return reply.status(403).send({ error: 'Comments are off for this channel' })
      }
      if (await isBlockedEitherWay(fastify.prisma, channel.userId, request.sessionUser!.id)) {
        return reply.status(403).send(BLOCKED_COMMENT_BODY)
      }

      const thread = await replyParent(fastify.prisma, parsed.data.parentId, {
        channelId: channel.id,
      })
      if (!thread.ok)
        return reply.status(400).send({ error: 'You can only reply to a comment here' })

      const comment = await fastify.prisma.comment.create({
        data: {
          body: parsed.data.body,
          authorId: request.sessionUser!.id,
          channelId: channel.id,
          parentId: thread.parent?.id ?? null,
          isQuestion: !thread.parent && (parsed.data.isQuestion ?? false),
        },
        select: {
          id: true,
          body: true,
          createdAt: true,
          parentId: true,
          isQuestion: true,
          author: { select: { username: true, displayName: true, avatarUrl: true } },
        },
      })
      if (thread.parent) {
        await notifyCommentReply(
          fastify.prisma,
          thread.parent.authorId,
          request.sessionUser!,
          comment.body,
          `/c/${routeParams.slug}`,
        ).catch((err: unknown) => fastify.log.warn({ err }, 'comment reply notification failed'))
      }

      await notifyArtistOfNewComment(
        fastify.prisma,
        channel.userId,
        commenterOf(request.sessionUser!),
        comment,
        { channelSlug: routeParams.slug },
      ).catch((err: unknown) => fastify.log.warn({ err }, 'comment notification failed'))

      return reply.status(201).send({
        id: comment.id,
        body: comment.body,
        createdAt: comment.createdAt,
        authorUsername: comment.author.username,
        authorDisplayName: userName(comment.author),
        authorAvatarUrl: comment.author.avatarUrl,
        parentId: comment.parentId,
        isQuestion: comment.isQuestion,
      })
    },
  )

  // GET /api/comments/event/:id
  fastify.get(
    '/api/comments/event/:id',
    {
      schema: {
        tags: ['comments'],
        summary: 'List comments on an event',
        description:
          'Newest comments on a published public (or fans-visible) artist event. Always `commentsEnabled: true`.',
        response: openApiResponse(CommentsListSchema, 'CommentsList'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })

      const event = await fastify.prisma.artistEvent.findFirst({
        where: {
          id: routeParams.id,
          status: 'PUBLISHED',
          ...eventVisibilityWhere(request.sessionUser?.id),
        },
        select: { userId: true },
      })
      if (!event) return reply.status(404).send({ error: 'Event not found' })

      const comments = await listComments(fastify.prisma, { eventId: routeParams.id }, event.userId)
      return reply.send({ comments, commentsEnabled: true })
    },
  )

  // POST /api/comments/event/:id { body }
  fastify.post(
    '/api/comments/event/:id',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['comments'],
        summary: 'Post a comment on an event',
        description: 'Answers 201. JSON body is validated in the handler, not by Fastify AJV.',
        body: openApiBody(CommentBodySchema, 'CommentBody'),
        response: openApiResponses([
          { status: 201, schema: CommentItemSchema, name: 'CommentItem' },
        ]),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const parsed = CommentBodySchema.safeParse(request.body)
      if (!parsed.success) return zodError(reply, parsed.error)

      const event = await fastify.prisma.artistEvent.findFirst({
        where: {
          id: routeParams.id,
          status: 'PUBLISHED',
          ...eventVisibilityWhere(request.sessionUser!.id),
        },
        select: { userId: true, title: true },
      })
      if (!event) return reply.status(404).send({ error: 'Event not found' })
      if (await isBlockedEitherWay(fastify.prisma, event.userId, request.sessionUser!.id)) {
        return reply.status(403).send(BLOCKED_COMMENT_BODY)
      }

      const thread = await replyParent(fastify.prisma, parsed.data.parentId, {
        eventId: routeParams.id,
      })
      if (!thread.ok)
        return reply.status(400).send({ error: 'You can only reply to a comment here' })

      const comment = await fastify.prisma.comment.create({
        data: {
          body: parsed.data.body,
          authorId: request.sessionUser!.id,
          eventId: routeParams.id,
          parentId: thread.parent?.id ?? null,
          isQuestion: !thread.parent && (parsed.data.isQuestion ?? false),
        },
        select: {
          id: true,
          body: true,
          createdAt: true,
          parentId: true,
          isQuestion: true,
          author: { select: { username: true, displayName: true, avatarUrl: true } },
        },
      })
      if (thread.parent) {
        await notifyCommentReply(
          fastify.prisma,
          thread.parent.authorId,
          request.sessionUser!,
          comment.body,
          `/events/${routeParams.id}`,
        ).catch((err: unknown) => fastify.log.warn({ err }, 'comment reply notification failed'))
      }

      await notifyArtistOfNewComment(
        fastify.prisma,
        event.userId,
        commenterOf(request.sessionUser!),
        comment,
        { event: { id: routeParams.id, title: event.title } },
      ).catch((err: unknown) => fastify.log.warn({ err }, 'comment notification failed'))

      return reply.status(201).send({
        id: comment.id,
        body: comment.body,
        createdAt: comment.createdAt,
        authorUsername: comment.author.username,
        authorDisplayName: userName(comment.author),
        authorAvatarUrl: comment.author.avatarUrl,
        parentId: comment.parentId,
        isQuestion: comment.isQuestion,
      })
    },
  )

  // DELETE /api/comments/:id — the comment's own author, the channel/track/event owner, or the board
  fastify.delete(
    '/api/comments/:id',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['comments'],
        summary: 'Delete a comment',
        description: 'Author, channel/track/event owner, or board. Answers 204.',
        response: openApiNoContentResponse(),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })

      const comment = await fastify.prisma.comment.findUnique({
        where: { id: routeParams.id },
        select: {
          authorId: true,
          sound: { select: { id: true, title: true, channel: { select: { userId: true } } } },
          channel: { select: { userId: true } },
          event: { select: { id: true, title: true, userId: true } },
        },
      })
      if (!comment) return reply.status(404).send({ error: 'Comment not found' })

      const ownerId =
        comment.sound?.channel.userId ?? comment.channel?.userId ?? comment.event?.userId
      const user = request.sessionUser!
      if (comment.authorId !== user.id && ownerId !== user.id && !user.isBoard) {
        return reply.status(403).send({ error: 'Not allowed to delete this comment' })
      }

      await fastify.prisma.comment.delete({ where: { id: routeParams.id } })
      // Only a board removal is announced: telling a commenter that the artist
      // deleted their comment would invite a fight the artist chose to avoid.
      if (user.isBoard && comment.authorId !== user.id && ownerId !== user.id) {
        await notifyOfBoardRemoval(
          fastify.prisma,
          {
            ownerId: comment.authorId,
            actorId: user.id,
            title: comment.sound
              ? `The board removed your comment on "${comment.sound.title}"`
              : comment.event
                ? `The board removed your comment on "${comment.event.title}"`
                : 'The board removed your comment',
            titleFi: comment.sound
              ? `Hallitus poisti kommenttisi kappaleessa "${comment.sound.title}"`
              : comment.event
                ? `Hallitus poisti kommenttisi tapahtumassa "${comment.event.title}"`
                : 'Hallitus poisti kommenttisi',
            url: comment.sound
              ? `/t/${comment.sound.id}`
              : comment.event
                ? `/events/${comment.event.id}`
                : '/help',
          },
          request.log,
        )
      }
      return reply.status(204).send()
    },
  )
}

export default commentsRoutes
