// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { config } from '../../config.js'
import { privateHlsSlugFromPath, verifyPrivateHlsMount } from '../../lib/private-hls-signed-url.js'
import { openApiMediaResponse } from '@tahti/shared'

/**
 * Caddy `forward_auth` target for PRIVATE live HLS (option A).
 *
 * When `PRIVATE_HLS_SIGNING_SECRET` is unset, always allows (hide-by-URL only).
 * PUBLIC / FAN_ONLY mounts stay open. PRIVATE mounts require a valid
 * `md5` + `expires` query (nginx secure_link_md5 compatible), including
 * segment GETs that reuse the playlist signature after edge rewrite.
 *
 * See docs/technical/private-hls-signed-get-spike.md.
 */
const hlsAuthRoute: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/internal/hls-auth',
    { schema: { response: openApiMediaResponse('text/plain') } },
    async (request, reply) => {
      if (!config.privateHlsSigningSecret) {
        return reply.status(200).send('ok')
      }

      const forwarded = request.headers['x-forwarded-uri']
      const rawUri =
        typeof forwarded === 'string' && forwarded.length > 0
          ? forwarded
          : ((request.query as { uri?: string }).uri ?? '')
      if (!rawUri) {
        return reply.status(400).send('uri required')
      }

      let path: string
      let md5: string | null
      let expiresRaw: string | null
      try {
        const base = 'http://hls.local'
        const url = new URL(rawUri, base)
        path = url.pathname
        md5 = url.searchParams.get('md5')
        expiresRaw = url.searchParams.get('expires')
      } catch {
        return reply.status(400).send('invalid uri')
      }

      const slug = privateHlsSlugFromPath(path)
      if (!slug) {
        return reply.status(403).send('denied')
      }

      const channel = await fastify.prisma.channel.findFirst({
        where: { slug },
        select: {
          broadcasts: {
            where: { endedAt: null, visibility: 'PRIVATE' },
            select: { id: true },
            take: 1,
          },
        },
      })
      if (!channel) {
        return reply.status(403).send('denied')
      }
      if (channel.broadcasts.length === 0) {
        return reply.status(200).send('ok')
      }

      if (!md5 || !expiresRaw) {
        return reply.status(403).send('unsigned')
      }
      const expiresAtSec = Number(expiresRaw)
      if (!verifyPrivateHlsMount(path, config.privateHlsSigningSecret, md5, expiresAtSec)) {
        return reply.status(403).send('invalid')
      }
      return reply.status(200).send('ok')
    },
  )
}

export default hlsAuthRoute
