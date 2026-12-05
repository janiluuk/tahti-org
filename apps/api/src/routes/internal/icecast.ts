// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { verifyIcecastSourcePass } from '../../lib/ingest-credentials.js'
import { restartChannelLiquidsoap, spawnChannelLiquidsoap } from '../../lib/orchestrator.js'
import { checkBroadcastCap, canAcceptSourceConnect } from '@tahti/shared/broadcast-cap'
import { endBroadcast, endOpenBroadcasts } from '@tahti/shared/broadcast-end'
import {
  broadcastSessionLogFields,
  IcecastConnectSchema,
  IcecastDisconnectSchema,
  IngestForbiddenTextSchema,
  IngestOkTextSchema,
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

// Icecast URL auth callbacks.
// Icecast sends: mount, user, pass (plus optional ip, agent) as form-encoded body.
// Return HTTP 200 to allow, non-200 to deny.
const icecastRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.post(
    '/internal/icecast/on_connect',
    {
      ...handlerValidatedBody,
      schema: {
        body: openApiBody(IcecastConnectSchema, 'IcecastConnect'),
        tags: ['internal'],
        response: openApiResponses([
          { status: 200, schema: IngestOkTextSchema, name: 'IngestOkText' },
          { status: 403, schema: IngestForbiddenTextSchema, name: 'IngestForbiddenText' },
        ]),
      },
    },
    async (request, reply) => {
      const parsed = IcecastConnectSchema.safeParse(request.body)
      if (!parsed.success) return reply.status(403).send('denied')
      const mount = parsed.data.mount
      const pass = parsed.data.pass ?? ''

      const slug = mount.replace(/^\/live\//, '')
      if (!slug) return reply.status(403).send('denied')

      const channel = await fastify.prisma.channel.findUnique({
        where: { slug },
        select: {
          id: true,
          liveSourcePassHash: true,
          liveSourcePassPreviousHash: true,
          liveSourcePassPreviousExpiresAt: true,
          state: true,
          userId: true,
          autoPublishBroadcast: true,
          autoRecordEnabled: true,
          user: { select: { tier: true } },
        },
      })

      if (!channel) return reply.status(403).send('denied')

      const valid = await verifyIcecastSourcePass(
        channel.liveSourcePassHash,
        {
          previousHash: channel.liveSourcePassPreviousHash,
          previousExpiresAt: channel.liveSourcePassPreviousExpiresAt,
        },
        pass,
      )
      if (!valid) {
        fastify.log.warn({ slug }, 'icecast on_connect: invalid source password')
        return reply.status(403).send('denied')
      }

      const cap = await checkBroadcastCap(fastify.prisma, channel.userId, channel.user.tier)
      if (!canAcceptSourceConnect(cap, channel.state)) {
        fastify.log.info({ slug }, 'icecast on_connect: weekly live cap reached')
        return reply.status(403).send('weekly_cap')
      }

      const resumedId = await resumeReconnectingSession(
        fastify.prisma,
        fastify.log,
        { id: channel.id, slug, autoRecordEnabled: channel.autoRecordEnabled },
        'ICECAST',
      )
      if (resumedId) {
        spawnChannelLiquidsoap(channel.id, slug, resumedId).catch((err: unknown) =>
          fastify.log.error({ err }, 'orchestrator spawn failed (icecast reconnect)'),
        )
        fastify.log.info(
          broadcastSessionLogFields({
            broadcastId: resumedId,
            channelId: channel.id,
            slug,
            source: 'ICECAST',
          }),
          'icecast source reconnected to live show',
        )
        return reply.status(200).send('ok')
      }

      // A fallback-rotation placeholder (or an abnormally-terminated previous session)
      // may still be open for this channel — close it out before starting a new one so
      // go-live's unordered findFirst({ endedAt: null }) can't grab the wrong row.
      await endOpenBroadcasts(fastify.prisma, channel.id)

      const broadcast = await fastify.prisma.broadcast.create({
        data: {
          channelId: channel.id,
          source: 'ICECAST',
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

      spawnChannelLiquidsoap(channel.id, slug, broadcast.id)
        .then(() =>
          visibility === 'PRIVATE'
            ? rerenderMirrorsForSession(
                fastify.prisma,
                fastify.log,
                { id: channel.id, slug },
                broadcast.id,
              )
            : undefined,
        )
        .catch((err: unknown) => fastify.log.error({ err }, 'orchestrator spawn failed (icecast)'))

      fastify.log.info(
        broadcastSessionLogFields({
          broadcastId: broadcast.id,
          channelId: channel.id,
          slug,
          source: 'ICECAST',
        }),
        'icecast source connected',
      )
      return reply.status(200).send('ok')
    },
  )

  fastify.post(
    '/internal/icecast/on_disconnect',
    {
      ...handlerValidatedBody,
      schema: {
        body: openApiBody(IcecastDisconnectSchema, 'IcecastDisconnect'),
        tags: ['internal'],
        response: openApiResponse(IngestOkTextSchema, 'IngestOkText'),
      },
    },
    async (request, reply) => {
      const parsed = IcecastDisconnectSchema.safeParse(request.body)
      if (!parsed.success) return reply.status(200).send('ok')
      const slug = parsed.data.mount.replace(/^\/live\//, '')
      if (!slug) return reply.status(200).send('ok')

      const channel = await fastify.prisma.channel.findUnique({
        where: { slug },
        select: { id: true, state: true, autoRecordEnabled: true },
      })

      if (!channel) return reply.status(200).send('ok')

      const heldId = await holdLiveSessionForReconnect(fastify.prisma, channel)
      if (heldId) {
        fastify.log.info(
          broadcastSessionLogFields({
            broadcastId: heldId,
            channelId: channel.id,
            slug,
            source: 'ICECAST',
          }),
          'icecast source lost; live show waiting for reconnect',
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
                  slug,
                  source: 'ICECAST',
                }),
              },
              'finalize-broadcast-recording enqueue failed',
            ),
          )
        }
        if (wasPrivate) {
          restartChannelLiquidsoap(channel.id, slug, broadcast.id).catch((err: unknown) =>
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
              slug,
              source: 'ICECAST',
            })
          : { slug, channelId: channel.id },
        'icecast source disconnected',
      )
      return reply.status(200).send('ok')
    },
  )

  fastify.post(
    '/internal/icecast/on_listen',
    {
      schema: { tags: ['internal'], response: openApiResponse(IngestOkTextSchema, 'IngestOkText') },
    },
    async (_request, reply) => {
      return reply.status(200).send('ok')
    },
  )
}

export default icecastRoutes
