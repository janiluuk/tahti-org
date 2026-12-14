// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { reconcileSoundPlayback } from '@tahti/db'
import { openApiResponses, TrackPlaybackFailedResponseSchema } from '@tahti/shared'
import { objectExists } from '../../lib/minio.js'

export const MISSING_AUDIO_REASON =
  'Audio file missing from storage (404) — re-upload before it can play again'

const trackPlaybackFailedRoute: FastifyPluginAsync = async (fastify) => {
  // Public — a player says a track would not load. The listener's word is
  // never taken: storage is asked for each playback file, and only a file
  // that storage says is gone takes the track out of play.
  fastify.post<{ Params: { id: string } }>(
    '/api/tracks/:id/playback-failed',
    {
      schema: {
        tags: ['tracks'],
        response: openApiResponses([
          { status: 202, schema: TrackPlaybackFailedResponseSchema, name: 'TrackPlaybackFailed' },
        ]),
        description:
          'Report a track that would not play; it is checked and taken out of play if its file is missing',
      },
    },
    async (request, reply) => {
      const sound = await fastify.prisma.sound.findUnique({
        where: { id: request.params.id },
        select: { id: true, status: true, unplayableAt: true, mp3Key: true, flacKey: true },
      })
      if (!sound) return reply.status(404).send({ error: 'Track not found' })
      if (sound.status !== 'READY' || sound.unplayableAt) {
        return reply
          .status(202)
          .send({ ok: true as const, unplayable: Boolean(sound.unplayableAt) })
      }
      const reconciled = await reconcileSoundPlayback(
        fastify.prisma,
        sound,
        objectExists,
        MISSING_AUDIO_REASON,
      )
      if (reconciled.outcome === 'throttled') {
        request.log.error(
          { soundId: sound.id },
          'ALERT: unplayable-audio limit reached; storage may be down',
        )
      }
      return reply
        .status(202)
        .send({ ok: true as const, unplayable: reconciled.outcome === 'quarantined' })
    },
  )
}

export default trackPlaybackFailedRoute
