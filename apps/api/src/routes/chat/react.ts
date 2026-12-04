// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { createHash } from 'node:crypto'
import type { FastifyPluginAsync } from 'fastify'
import {
  ChatOkResponseSchema,
  ChatReactSchema,
  ChatTokenOnlyResponseSchema,
  SlugParamSchema,
  openApiBody,
  openApiResponse,
  parseRouteParams,
} from '@tahti/shared'
import { config } from '../../config.js'
import { isBlockedEitherWay } from '../../lib/user-blocks.js'

// In-memory rate limit: max 3 reactions per fingerprint per 5s window
const reactBucket = new Map<string, { count: number; reset: number }>()

function checkReactLimit(key: string): boolean {
  const now = Date.now()
  const entry = reactBucket.get(key)
  if (!entry || now > entry.reset) {
    reactBucket.set(key, { count: 1, reset: now + 5_000 })
    return true
  }
  if (entry.count >= 3) return false
  entry.count++
  return true
}

// Periodically prune stale entries (unref so one-shot scripts can exit)
const pruneTimer = setInterval(() => {
  const now = Date.now()
  for (const [k, v] of reactBucket) {
    if (now > v.reset) reactBucket.delete(k)
  }
}, 60_000)
pruneTimer.unref()

const chatReactRoute: FastifyPluginAsync = async (fastify) => {
  // POST /api/chat/:slug/react { emoji: string }
  fastify.post(
    '/api/chat/:slug/react',
    {
      schema: {
        tags: ['chat'],
        body: openApiBody(ChatReactSchema, 'ChatReact'),
        response: openApiResponse(ChatOkResponseSchema, 'ChatOk'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { slug } = routeParams
      const parsed = ChatReactSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid emoji' })
      }
      const { emoji } = parsed.data

      const ip = request.ip ?? '0.0.0.0'
      const ua = (request.headers['user-agent'] as string | undefined) ?? ''
      const fingerprint = createHash('sha256').update(`${ip}:${ua}`).digest('hex').slice(0, 16)

      if (!checkReactLimit(fingerprint)) {
        return reply.status(429).send({ error: 'Slow down' })
      }

      const channel = await fastify.prisma.channel.findUnique({
        where: { slug },
        select: { id: true, userId: true, user: { select: { chatEnabled: true } } },
      })

      if (!channel) return reply.status(404).send({ error: 'Channel not found' })
      // Reactions are part of the chat: when the owner turns chat off, the
      // room goes quiet for emoji too.
      if (!channel.user.chatEnabled) return reply.status(403).send({ error: 'chat_disabled' })

      // Reactions float over the stream for everyone watching, so someone
      // banned from the chat could keep flooding the room with them. The ban
      // is looked up under the same per-channel fingerprint the chat token
      // route issues, and a block between the sender and the owner counts
      // the same way it does for chat messages.
      const chatFingerprint = createHash('sha256')
        .update(`${ip}:${ua}:${channel.id}:${process.env.FINGERPRINT_SALT ?? 'dev-salt'}`)
        .digest('hex')
        .slice(0, 16)
      const ban = await fastify.prisma.chatBan.findUnique({
        where: {
          channelId_fingerprintHash: { channelId: channel.id, fingerprintHash: chatFingerprint },
        },
        select: { id: true },
      })
      if (ban) return reply.status(403).send({ error: 'banned' })
      const senderId = request.sessionUser?.id
      if (
        senderId &&
        senderId !== channel.userId &&
        (await isBlockedEitherWay(fastify.prisma, channel.userId, senderId))
      ) {
        return reply.status(403).send({ error: 'banned' })
      }

      // Anchor to the currently-live broadcast (if any) so this reaction can
      // later be replayed at the right moment against the recording —
      // Broadcast.soundId links a finished broadcast to its sound
      // item. Reactions fired with nothing live (e.g. a stale tab) have no
      // meaningful show timeline to anchor to, so they're only broadcast
      // live via Centrifugo below, not persisted.
      const liveBroadcast = await fastify.prisma.broadcast.findFirst({
        where: { channelId: channel.id, endedAt: null },
        orderBy: { startedAt: 'desc' },
        select: { id: true, wentLiveAt: true, startedAt: true },
      })
      if (liveBroadcast) {
        const anchor = liveBroadcast.wentLiveAt ?? liveBroadcast.startedAt
        const elapsedSec = Math.max(0, (Date.now() - anchor.getTime()) / 1000)
        await fastify.prisma.broadcastReaction
          .create({ data: { broadcastId: liveBroadcast.id, emoji, elapsedSec } })
          .catch((err: unknown) => fastify.log.warn({ err }, 'broadcast reaction persist failed'))
      }

      // Publish via Centrifugo server API
      await fetch(`${config.centrifugo.apiUrl}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `apikey ${config.centrifugo.apiKey}`,
        },
        body: JSON.stringify({
          method: 'publish',
          params: {
            channel: `reactions:${slug}`,
            data: { emoji, ts: Date.now() },
          },
        }),
      }).catch((err: unknown) => fastify.log.warn({ err }, 'centrifugo publish failed'))

      return reply.send({ ok: true })
    },
  )

  // GET /api/chat/:slug/reactions-token — anonymous Centrifugo token for reactions channel
  fastify.get(
    '/api/chat/:slug/reactions-token',
    {
      schema: {
        tags: ['chat'],
        response: openApiResponse(ChatTokenOnlyResponseSchema, 'ChatTokenOnly'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { slug } = routeParams

      const channel = await fastify.prisma.channel.findUnique({
        where: { slug },
        select: { id: true },
      })

      if (!channel) return reply.status(404).send({ error: 'Channel not found' })

      const { signCentrifugoToken } = await import('../../lib/centrifugo-jwt.js')
      const token = signCentrifugoToken({ sub: `anon:${Date.now()}` }, 7200)

      return reply.send({ token })
    },
  )
}

export default chatReactRoute
