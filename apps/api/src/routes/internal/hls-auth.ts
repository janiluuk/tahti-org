// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { config } from '../../config.js'
import { checkHlsAccess, forwardedHlsUri } from '../../lib/private-hls-access.js'
import { openApiMediaResponse } from '@tahti/shared'

/**
 * Caddy `forward_auth` target for PRIVATE live HLS (option A). PUBLIC /
 * FAN_ONLY mounts stay open; PRIVATE mounts need a valid `md5` + `expires`,
 * including segment GETs that reuse the playlist signature after
 * `/internal/hls-playlist` stamped it. See
 * docs/technical/private-hls-signed-get-spike.md.
 */
const hlsAuthRoute: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/internal/hls-auth',
    { schema: { response: openApiMediaResponse('text/plain') } },
    async (request, reply) => {
      const access = await checkHlsAccess(
        fastify.prisma,
        forwardedHlsUri(request.headers, request.query),
        config.privateHlsSigningSecret,
      )
      if (!access.ok) return reply.status(access.status).send(access.reason)
      return reply.status(200).send('ok')
    },
  )
}

export default hlsAuthRoute
