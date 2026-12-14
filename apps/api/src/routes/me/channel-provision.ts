// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { nanoid } from 'nanoid'
import { requireAuth } from '../../plugins/auth.js'
import { assignPresetCovers } from '../../lib/artwork-presets.js'
import { ensureChannelOwnerModerator } from '../../lib/channel-owner-moderator.js'
import { hashPassword } from '../../lib/password.js'
import { openApiResponses, ChannelProvisionedSchema } from '@tahti/shared'

/** Self-service channel provisioning for accounts created without one (e.g. legacy listener accounts). */
const channelProvisionRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.post(
    '/api/me/channel/provision',
    {
      schema: {
        response: openApiResponses([
          { status: 201, schema: ChannelProvisionedSchema, name: 'ChannelProvisioned' },
        ]),
      },
      preHandler: requireAuth,
    },
    async (request, reply) => {
      const user = request.sessionUser!

      const existing = await fastify.prisma.channel.findUnique({ where: { userId: user.id } })
      if (existing) {
        return reply.status(409).send({ error: 'Channel already exists.' })
      }

      const slug = user.username
      const liveSourceMount = `/live/${slug}`
      const liveSourcePass = nanoid(24)
      const rtmpStreamKey = `${slug}__${nanoid(32)}`
      const [liveSourcePassHash, rtmpStreamKeyHash, commentDefaults] = await Promise.all([
        hashPassword(liveSourcePass),
        hashPassword(rtmpStreamKey),
        fastify.prisma.user.findUniqueOrThrow({
          where: { id: user.id },
          select: { defaultChannelCommentsEnabled: true },
        }),
      ])

      const channel = await fastify.prisma.channel.create({
        data: {
          userId: user.id,
          slug,
          liveSourceMount,
          liveSourcePass,
          liveSourcePassHash,
          rtmpStreamKey,
          rtmpStreamKeyHash,
          commentsEnabled: commentDefaults.defaultChannelCommentsEnabled,
        },
        select: { id: true, slug: true },
      })
      await ensureChannelOwnerModerator(fastify.prisma, channel.id, user.id)
      await assignPresetCovers(fastify.prisma, 'avatar', [user.id])

      return reply.status(201).send({ slug: channel.slug })
    },
  )
}

export default channelProvisionRoutes
