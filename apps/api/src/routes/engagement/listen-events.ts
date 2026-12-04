// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { createHash } from 'node:crypto'
import type { FastifyPluginAsync } from 'fastify'
import { Prisma, getUserIntegrationCredential } from '@tahti/db'
import {
  RecordListenResponseSchema,
  RecordListenSchema,
  openApiResponse,
  openApiBody,
} from '@tahti/shared'
import { resolveChannelUrl } from '../../lib/channel-url.js'
import { submitListenBrainzListen } from '../../lib/listenbrainz.js'
import { submitLastFmScrobble } from '../../lib/lastfm.js'
import { config } from '../../config.js'
import { trackArtistName } from '../../lib/safe-names.js'
import { handlerValidatedBody } from '../../lib/handler-validated-body.js'

// In-memory rate limit: max 60 listen-events per listener per hour — bounds
// abuse (rapidly "voting" for many tracks) without constraining a genuine
// listening session, since real dedup already caps it to 1/track/day anyway.
const listenBucket = new Map<string, { count: number; reset: number }>()

function checkListenLimit(key: string): boolean {
  const now = Date.now()
  const entry = listenBucket.get(key)
  if (!entry || now > entry.reset) {
    listenBucket.set(key, { count: 1, reset: now + 60 * 60_000 })
    return true
  }
  if (entry.count >= 60) return false
  entry.count++
  return true
}

const pruneTimer = setInterval(() => {
  const now = Date.now()
  for (const [k, v] of listenBucket) {
    if (now > v.reset) listenBucket.delete(k)
  }
}, 60_000)
pruneTimer.unref()

function todayUtcBucket(): string {
  return new Date().toISOString().slice(0, 10)
}

const listenEventsRoutes: FastifyPluginAsync = async (fastify) => {
  // POST /api/listen-events { soundId } — fired by the player once a
  // track has played long enough to count as a real listen. Never errors on
  // "not eligible"/"already counted" — those just return recorded: false.
  fastify.post(
    '/api/listen-events',
    {
      ...handlerValidatedBody,
      schema: {
        body: openApiBody(RecordListenSchema, 'RecordListenBody'),
        tags: ['engagement'],
        summary: 'Record a counted listen',
        description:
          'Player fires once a track has played long enough to count. `{ recorded: false }` is success for ineligible/already-counted/own-track — never an error. Signed-in ListenBrainz/Last.fm scrobbles are fire-and-forget and never change this body.',
        response: openApiResponse(RecordListenResponseSchema, 'RecordListen'),
      },
    },
    async (request, reply) => {
      const parsed = RecordListenSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: parsed.error.issues[0]?.message ?? 'Invalid request' })
      }

      const sessionUser = request.sessionUser
      const dedupeKey = sessionUser
        ? `user:${sessionUser.id}`
        : `anon:${createHash('sha256')
            .update(`${request.ip ?? '0.0.0.0'}:${(request.headers['user-agent'] as string) ?? ''}`)
            .digest('hex')
            .slice(0, 16)}`

      if (!checkListenLimit(dedupeKey)) {
        return reply.send({ recorded: false })
      }

      const item = await fastify.prisma.sound.findUnique({
        where: { id: parsed.data.soundId },
        select: {
          id: true,
          title: true,
          artistName: true,
          isPublic: true,
          status: true,
          topListsEligible: true,
          channel: {
            select: {
              slug: true,
              userId: true,
              user: { select: { username: true, displayName: true } },
            },
          },
        },
      })
      if (!item || !item.isPublic || item.status !== 'READY' || !item.topListsEligible) {
        return reply.send({ recorded: false })
      }
      // An artist playing their own track is not a listen: it would let anyone
      // nudge their own tracks up the charts by pressing play each day.
      if (sessionUser && sessionUser.id === item.channel.userId) {
        return reply.send({ recorded: false })
      }

      try {
        await fastify.prisma.listenEvent.create({
          data: { soundId: item.id, dedupeKey, dayBucket: todayUtcBucket() },
        })
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          return reply.send({ recorded: false })
        }
        throw err
      }

      if (sessionUser) {
        void (async () => {
          const trackName = item.title.trim()
          const artistName = trackArtistName(item)
          if (!trackName || !artistName) return

          const listenedAt = Math.floor(Date.now() / 1000)
          const originUrl = resolveChannelUrl(item.channel.slug, {
            hash: `sound-item-${item.id}`,
          })

          const releaseTrack = await fastify.prisma.releaseTrack.findFirst({
            where: { soundId: item.id, musicbrainzRecordingId: { not: null } },
            select: { musicbrainzRecordingId: true },
          })

          const lbCredential = await getUserIntegrationCredential(
            fastify.prisma,
            sessionUser.id,
            'listenbrainz',
          )
          const userToken = lbCredential?.userToken?.trim()
          if (userToken) {
            const result = await submitListenBrainzListen(userToken, {
              listenedAt,
              artistName,
              trackName,
              recordingMbid: releaseTrack?.musicbrainzRecordingId ?? undefined,
              originUrl,
            })
            if (!result.ok) {
              request.log.warn(
                { error: result.error, soundId: item.id },
                'ListenBrainz scrobble failed',
              )
            }
          }

          const lastfmCredential = await getUserIntegrationCredential(
            fastify.prisma,
            sessionUser.id,
            'lastfm',
          )
          const sessionKey = lastfmCredential?.sessionKey?.trim()
          const apiKey = lastfmCredential?.apiKey?.trim() || config.lastfm.apiKey
          const apiSecret = lastfmCredential?.apiSecret?.trim() || config.lastfm.apiSecret
          if (sessionKey && apiKey && apiSecret) {
            const result = await submitLastFmScrobble({ apiKey, apiSecret }, sessionKey, {
              artistName,
              trackName,
              listenedAt,
            })
            if (!result.ok) {
              request.log.warn({ error: result.error, soundId: item.id }, 'Last.fm scrobble failed')
            }
          }
        })().catch((err: unknown) => request.log.warn({ err, soundId: item.id }, 'Scrobble failed'))
      }

      return reply.send({ recorded: true })
    },
  )
}

export default listenEventsRoutes
