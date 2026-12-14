// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { verifyRtmpStreamName } from '../../lib/ingest-credentials.js'
import { restartChannelLiquidsoap, spawnChannelLiquidsoap } from '../../lib/orchestrator.js'
import { checkBroadcastCap, canAcceptSourceConnect } from '@tahti/shared/broadcast-cap'
import { endBroadcast, endOpenBroadcasts } from '@tahti/shared/broadcast-end'
import {
  broadcastSessionLogFields,
  IngestForbiddenTextSchema,
  IngestInvalidTextSchema,
  IngestOkTextSchema,
  RtmpPublishAllowTextSchema,
  RtmpWebhookBodySchema,
  openApiBody,
  openApiResponse,
  openApiResponses,
} from '@tahti/shared'
import { enqueueFinalizeBroadcastRecording } from '../../lib/queue.js'
import { initGreenRoomForBroadcast } from '../../lib/green-room.js'
import {
  holdLiveSessionForReconnect,
  rerenderMirrorsForSession,
  resumeReconnectingSession,
} from '../../lib/broadcast-ingest.js'
import { applyShowDraftOnConnect } from '../../lib/broadcast-show-info.js'
import { handlerValidatedBody } from '../../lib/handler-validated-body.js'

// nginx-rtmp sends form-encoded bodies to on_publish / on_done / on_update
const rtmpRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.post(
    '/internal/rtmp/on_publish',
    {
      ...handlerValidatedBody,
      config: { rawBody: true },
      schema: {
        body: openApiBody(RtmpWebhookBodySchema, 'RtmpWebhookBody'),
        tags: ['internal'],
        response: openApiResponses([
          { status: 200, schema: RtmpPublishAllowTextSchema, name: 'RtmpPublishAllowText' },
          { status: 400, schema: IngestInvalidTextSchema, name: 'IngestInvalidText' },
          { status: 403, schema: IngestForbiddenTextSchema, name: 'IngestForbiddenText' },
        ]),
      },
    },
    async (request, reply) => {
      const parsed = RtmpWebhookBodySchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send('invalid')
      }
      const streamName = parsed.data.name

      const channel = await fastify.prisma.channel.findFirst({
        where: {
          slug: streamName.split('__')[0],
        },
        select: {
          id: true,
          slug: true,
          rtmpStreamKey: true,
          rtmpStreamKeyHash: true,
          rtmpStreamKeyPreviousHash: true,
          rtmpStreamKeyPreviousExpiresAt: true,
          state: true,
          userId: true,
          autoPublishBroadcast: true,
          autoRecordEnabled: true,
          user: { select: { tier: true } },
        },
      })

      if (!channel) {
        fastify.log.warn({ streamName }, 'rtmp on_publish: channel not found')
        return reply.status(403).send('denied')
      }

      const valid = await verifyRtmpStreamName(
        channel.rtmpStreamKeyHash,
        {
          previousHash: channel.rtmpStreamKeyPreviousHash,
          previousExpiresAt: channel.rtmpStreamKeyPreviousExpiresAt,
        },
        streamName,
      )
      if (!valid) {
        fastify.log.warn({ slug: channel.slug }, 'rtmp on_publish: invalid stream key')
        return reply.status(403).send('denied')
      }

      const cap = await checkBroadcastCap(fastify.prisma, channel.userId, channel.user.tier)
      if (!canAcceptSourceConnect(cap, channel.state)) {
        fastify.log.info({ slug: channel.slug }, 'rtmp on_publish: weekly live cap reached')
        return reply.status(403).send('weekly_cap')
      }

      const resumedId = await resumeReconnectingSession(
        fastify.prisma,
        fastify.log,
        { id: channel.id, slug: channel.slug, autoRecordEnabled: channel.autoRecordEnabled },
        'RTMP',
      )
      if (resumedId) {
        spawnChannelLiquidsoap(channel.id, channel.slug, resumedId).catch((err: unknown) =>
          fastify.log.error({ err }, 'orchestrator spawn failed (rtmp reconnect)'),
        )
        fastify.log.info(
          broadcastSessionLogFields({
            broadcastId: resumedId,
            channelId: channel.id,
            slug: channel.slug,
            source: 'RTMP',
          }),
          'rtmp source reconnected to live show',
        )
        return reply.status(200).send('allowed')
      }

      // A fallback-rotation placeholder (or an abnormally-terminated previous session)
      // may still be open for this channel — close it out before starting a new one so
      // go-live's unordered findFirst({ endedAt: null }) can't grab the wrong row.
      await endOpenBroadcasts(fastify.prisma, channel.id)

      const broadcast = await fastify.prisma.broadcast.create({
        data: {
          channelId: channel.id,
          source: 'RTMP',
          autoPublish: channel.autoPublishBroadcast,
        },
      })

      const visibility = await applyShowDraftOnConnect(
        fastify.prisma,
        channel.id,
        broadcast.id,
      ).catch((err: unknown) => {
        fastify.log.warn({ err, broadcastId: broadcast.id }, 'show info draft apply failed')
        return null
      })

      // Connecting only puts the channel in private PREVIEW — only the artist can hear it
      // in the studio until they explicitly promote to LIVE via /api/me/channel/go-live.
      await fastify.prisma.channel.update({
        where: { id: channel.id },
        data: { state: 'PREVIEW' },
      })

      initGreenRoomForBroadcast(fastify.prisma, channel.id, broadcast.id).catch((err: unknown) =>
        fastify.log.warn({ err, broadcastId: broadcast.id }, 'green room init failed'),
      )

      spawnChannelLiquidsoap(channel.id, channel.slug, broadcast.id)
        .then(() =>
          visibility === 'PRIVATE'
            ? rerenderMirrorsForSession(
                fastify.prisma,
                fastify.log,
                { id: channel.id, slug: channel.slug },
                broadcast.id,
              )
            : undefined,
        )
        .catch((err: unknown) => fastify.log.error({ err }, 'orchestrator spawn failed'))

      fastify.log.info(
        broadcastSessionLogFields({
          broadcastId: broadcast.id,
          channelId: channel.id,
          slug: channel.slug,
          source: 'RTMP',
        }),
        'rtmp stream started',
      )
      return reply.status(200).send('allowed')
    },
  )

  fastify.post(
    '/internal/rtmp/on_done',
    {
      ...handlerValidatedBody,
      schema: {
        body: openApiBody(RtmpWebhookBodySchema, 'RtmpWebhookBody'),
        tags: ['internal'],
        response: openApiResponse(IngestOkTextSchema, 'IngestOkText'),
      },
    },
    async (request, reply) => {
      const parsed = RtmpWebhookBodySchema.safeParse(request.body)
      if (!parsed.success) return reply.status(200).send('ok')
      const streamName = parsed.data.name

      const channel = await fastify.prisma.channel.findFirst({
        where: { slug: streamName.split('__')[0] },
        select: { id: true, slug: true, state: true, autoRecordEnabled: true },
      })

      if (!channel) return reply.status(200).send('ok')

      const heldId = await holdLiveSessionForReconnect(fastify.prisma, channel)
      if (heldId) {
        fastify.log.info(
          broadcastSessionLogFields({
            broadcastId: heldId,
            channelId: channel.id,
            slug: channel.slug,
            source: 'RTMP',
          }),
          'rtmp source lost; live show waiting for reconnect',
        )
        return reply.status(200).send('ok')
      }

      const broadcast = await fastify.prisma.broadcast.findFirst({
        where: { channelId: channel.id, endedAt: null },
        orderBy: { startedAt: 'desc' },
        select: {
          id: true,
          wentLiveAt: true,
          visibility: true,
          source: true,
        },
      })

      if (broadcast) {
        const wasPrivate = broadcast.visibility === 'PRIVATE'
        await endBroadcast(fastify.prisma, broadcast.id)
        // A session that never went LIVE (preview-only) has no public sound to finalize.
        // M35: artist can opt out of auto-recording per channel.
        if (broadcast.wentLiveAt && channel.autoRecordEnabled) {
          enqueueFinalizeBroadcastRecording(broadcast.id).catch((err: unknown) =>
            fastify.log.error(
              {
                err,
                ...broadcastSessionLogFields({
                  broadcastId: broadcast.id,
                  channelId: channel.id,
                  slug: channel.slug,
                  source: 'RTMP',
                }),
              },
              'finalize-broadcast-recording enqueue failed',
            ),
          )
        }
        // PRIVATE sessions strip alwaysMirror targets from Liquidsoap; re-render
        // once the session is ended so 24/7 mirrors come back.
        if (wasPrivate) {
          restartChannelLiquidsoap(channel.id, channel.slug, broadcast.id).catch((err: unknown) =>
            fastify.log.error(
              { err, broadcastId: broadcast.id, channelId: channel.id },
              'liquidsoap mirror restore after PRIVATE end failed',
            ),
          )
        }
      }

      await fastify.prisma.channel.update({
        where: { id: channel.id },
        data: { state: 'OFFLINE', goneLiveAt: null },
      })

      fastify.log.info(
        broadcast
          ? broadcastSessionLogFields({
              broadcastId: broadcast.id,
              channelId: channel.id,
              slug: channel.slug,
              source: 'RTMP',
            })
          : { slug: channel.slug, channelId: channel.id },
        'rtmp stream ended',
      )
      return reply.status(200).send('ok')
    },
  )

  fastify.post(
    '/internal/rtmp/on_update',
    {
      schema: { tags: ['internal'], response: openApiResponse(IngestOkTextSchema, 'IngestOkText') },
    },
    async (_request, reply) => {
      return reply.status(200).send('ok')
    },
  )
}

export default rtmpRoutes
