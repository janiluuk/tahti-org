// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { GetObjectCommand } from '@aws-sdk/client-s3'
import { config } from '../../config.js'
import { s3 } from '../../lib/minio.js'
import { checkHlsAccess, forwardedHlsUri } from '../../lib/private-hls-access.js'
import { stampPrivateHlsPlaylistBody } from '../../lib/private-hls-signed-url.js'
import { openApiMediaResponse } from '@tahti/shared'

export type ReadLivePlaylist = (key: string) => Promise<string | null>

async function readFromMinio(key: string): Promise<string | null> {
  try {
    const res = await s3.send(
      new GetObjectCommand({ Bucket: config.liveStreamsCheck.bucket, Key: key }),
    )
    return res.Body ? await res.Body.transformToString('utf-8') : null
  } catch {
    return null
  }
}

/**
 * The edge sends signed live playlist requests here instead of straight to
 * MinIO (Caddy `@signedPlaylist`), so a PRIVATE show's segment lines carry
 * the playlist's `md5` + `expires` and pass `/internal/hls-auth`. Unsigned
 * playlists never come here, so PUBLIC streams keep their cached path.
 */
export function hlsPlaylistRoute(read: ReadLivePlaylist = readFromMinio): FastifyPluginAsync {
  return async (fastify) => {
    fastify.get(
      '/internal/hls-playlist',
      { schema: { response: openApiMediaResponse('application/vnd.apple.mpegurl') } },
      async (request, reply) => {
        const access = await checkHlsAccess(
          fastify.prisma,
          forwardedHlsUri(request.headers, request.query),
          config.privateHlsSigningSecret,
        )
        if (!access.ok) return reply.status(access.status).send(access.reason)
        if (!access.path.endsWith('.m3u8')) return reply.status(400).send('not a playlist')
        const key = access.path.replace(/^\/+/, '').replace(/^hls-live\//, '')
        const body = await read(key)
        if (body === null) return reply.status(404).send('not found')
        const { signature } = access
        reply
          .header('Content-Type', 'application/vnd.apple.mpegurl')
          .header('Cache-Control', 'no-store')
        return reply.send(
          signature ? stampPrivateHlsPlaylistBody(body, signature.md5, signature.expires) : body,
        )
      },
    )
  }
}

export default hlsPlaylistRoute()
