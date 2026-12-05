// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { availableUserWhere } from '@tahti/db'
import {
  IdParamSchema,
  TrackPlaybackDetailsSchema,
  TrackReactionCreateSchema,
  TrackReactionItemSchema,
  openApiBody,
  openApiResponse,
  openApiResponses,
  parseRouteParams,
} from '@tahti/shared'
import { requireAuth } from '../../plugins/auth.js'
import { config } from '../../config.js'
import { resolveChannelUrl } from '../../lib/channel-url.js'
import { trackArtistName, userName } from '../../lib/safe-names.js'
import { isBlockedEitherWay } from '../../lib/user-blocks.js'
import { handlerValidatedBody } from '../../lib/handler-validated-body.js'

interface TracklistEntry {
  startSec: number
  title: string
  artist?: string | null
}

function parseTracklist(raw: unknown): TracklistEntry[] | null {
  if (!Array.isArray(raw)) return null
  return raw
    .filter(
      (e): e is TracklistEntry => !!e && typeof e === 'object' && 'startSec' in e && 'title' in e,
    )
    .map((e) => ({
      startSec: Number(e.startSec),
      title: String(e.title),
      artist: e.artist ?? null,
    }))
}

// In-memory rate limit: max 20 reactions per user per 60s window
const reactionBucket = new Map<string, { count: number; reset: number }>()

function checkReactionLimit(userId: string): boolean {
  const now = Date.now()
  const entry = reactionBucket.get(userId)
  if (!entry || now > entry.reset) {
    reactionBucket.set(userId, { count: 1, reset: now + 60_000 })
    return true
  }
  if (entry.count >= 20) return false
  entry.count++
  return true
}

const pruneTimer = setInterval(() => {
  const now = Date.now()
  for (const [k, v] of reactionBucket) {
    if (now > v.reset) reactionBucket.delete(k)
  }
}, 60_000)
pruneTimer.unref()

async function publishLovedMessage(params: {
  slug: string
  actorDisplayName: string
  trackTitle: string
  trackId: string
}) {
  const { slug, actorDisplayName, trackTitle, trackId } = params
  await fetch(`${config.centrifugo.apiUrl}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `apikey ${config.centrifugo.apiKey}`,
    },
    body: JSON.stringify({
      method: 'publish',
      params: {
        channel: `channel:${slug}`,
        data: {
          handle: 'Tahti',
          text: `${actorDisplayName} loved ${trackTitle}`,
          system: true,
          href: resolveChannelUrl(slug, { hash: `sound-item-${trackId}` }),
          ts: Date.now(),
        },
      },
    }),
  })
}

const trackReactionsRoutes: FastifyPluginAsync = async (fastify) => {
  // GET /api/reactions/track/:id — waveform peaks, reaction markers, and the
  // identity/tracklist info the full player's fullscreen mode shows.
  fastify.get(
    '/api/reactions/track/:id',
    {
      schema: {
        tags: ['engagement'],
        summary: 'Track playback details and reaction markers',
        description:
          'Waveform peaks, reaction markers, and identity/tracklist for the full player. Public tracks only.',
        response: openApiResponse(TrackPlaybackDetailsSchema, 'TrackPlaybackDetails'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })

      const item = await fastify.prisma.sound.findFirst({
        where: { id: routeParams.id, channel: { user: availableUserWhere } },
        select: {
          id: true,
          title: true,
          artistName: true,
          peaks: true,
          tracklist: true,
          isPublic: true,
          channel: {
            select: {
              slug: true,
              user: { select: { username: true, displayName: true, avatarUrl: true } },
            },
          },
        },
      })
      if (!item || !item.isPublic) return reply.status(404).send({ error: 'Track not found' })

      const reactions = await fastify.prisma.trackReaction.findMany({
        where: { soundId: routeParams.id },
        orderBy: { createdAt: 'asc' },
        take: 500,
        select: { id: true, type: true, positionSec: true, createdAt: true },
      })

      // Broadcast.soundId is a plain unique column, not a declared
      // Prisma relation (no matching field exists on Sound) — an
      // explicit lookup instead of a nested select.
      const broadcast = await fastify.prisma.broadcast.findUnique({
        where: { soundId: routeParams.id },
        select: { reactions: { select: { emoji: true, elapsedSec: true } } },
      })

      return reply.send({
        title: item.title,
        artistName: trackArtistName(item),
        artistAvatarUrl: item.channel.user.avatarUrl,
        channelSlug: item.channel.slug,
        tracklist: parseTracklist(item.tracklist),
        peaks: (item.peaks as number[] | null) ?? null,
        reactions,
        broadcastReactions: broadcast?.reactions ?? [],
      })
    },
  )

  // POST /api/reactions/track/:id { type, positionSec }
  fastify.post(
    '/api/reactions/track/:id',
    {
      ...handlerValidatedBody,
      preHandler: requireAuth,
      schema: {
        body: openApiBody(TrackReactionCreateSchema, 'TrackReactionCreate'),
        tags: ['engagement'],
        summary: 'Drop a reaction on a track',
        description:
          'Answers 201. JSON body `{ type, positionSec }` is validated in the handler, not by Fastify AJV. Rate-limited to 20/min.',
        response: openApiResponses([
          { status: 201, schema: TrackReactionItemSchema, name: 'TrackReactionItem' },
        ]),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const parsed = TrackReactionCreateSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: parsed.error.issues[0]?.message ?? 'Invalid request' })
      }

      const user = request.sessionUser!
      if (!checkReactionLimit(user.id)) {
        return reply.status(429).send({ error: 'Slow down' })
      }

      const item = await fastify.prisma.sound.findFirst({
        where: { id: routeParams.id, isPublic: true, channel: { user: availableUserWhere } },
        select: {
          id: true,
          title: true,
          durationSec: true,
          channel: { select: { slug: true, userId: true } },
        },
      })
      if (!item) return reply.status(404).send({ error: 'Track not found' })
      // A block either way stops a new reaction, the same as a love; it
      // answers like a missing track.
      if (
        item.channel.userId !== user.id &&
        (await isBlockedEitherWay(fastify.prisma, item.channel.userId, user.id))
      ) {
        return reply.status(404).send({ error: 'Track not found' })
      }

      const positionSec = item.durationSec
        ? Math.min(parsed.data.positionSec, item.durationSec)
        : parsed.data.positionSec

      const reaction = await fastify.prisma.trackReaction.create({
        data: {
          soundId: item.id,
          userId: user.id,
          type: parsed.data.type,
          positionSec,
        },
        select: { id: true, type: true, positionSec: true, createdAt: true },
      })

      // A listener can drop LOVE markers all along a track; the chat hears
      // about the first one only, not every tap.
      const firstLove =
        parsed.data.type === 'LOVE' &&
        (await fastify.prisma.trackReaction.count({
          where: { soundId: item.id, userId: user.id, type: 'LOVE' },
        })) === 1
      if (firstLove) {
        publishLovedMessage({
          slug: item.channel.slug,
          actorDisplayName: userName(user),
          trackTitle: item.title,
          trackId: item.id,
        }).catch((err: unknown) => fastify.log.warn({ err }, 'centrifugo publish failed'))
      }

      return reply.status(201).send(reaction)
    },
  )
}

export default trackReactionsRoutes
