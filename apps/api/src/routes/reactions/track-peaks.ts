// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { availableUserWhere } from '@tahti/db'
import {
  TrackPeaksQuerySchema,
  TrackPeaksResponseSchema,
  downsamplePeaks,
  openApiResponse,
} from '@tahti/shared'

/** Row waveforms for a page of track ids. Artist profiles leave `peaks` out of
 * their (often hundreds of rows) track list, so the client asks here for the
 * rows it shows. Public tracks only; private, missing or waveform-less ids are
 * left out of the map. */
const trackPeaksRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/v1/tracks/peaks',
    {
      schema: {
        tags: ['engagement'],
        summary: 'Row waveforms for up to 60 public tracks',
        description:
          'Query `ids` is a comma-separated list of track ids (max 60); `buckets` (16-600, default 200) is the waveform length.',
        response: openApiResponse(TrackPeaksResponseSchema, 'TrackPeaks'),
      },
    },
    async (request, reply) => {
      const parsed = TrackPeaksQuerySchema.safeParse(request.query)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid ids' })
      }
      const { ids, buckets } = parsed.data
      const rows = await fastify.prisma.sound.findMany({
        where: {
          id: { in: ids },
          isPublic: true,
          status: 'READY',
          channel: { user: availableUserWhere },
        },
        select: { id: true, peaks: true },
      })
      const peaks: Record<string, number[]> = {}
      for (const row of rows) {
        const values = row.peaks as number[] | null
        if (Array.isArray(values) && values.length > 0) {
          peaks[row.id] = downsamplePeaks(values, buckets)
        }
      }
      void reply.header('Cache-Control', 'public, max-age=300')
      return reply.send({ peaks })
    },
  )
}

export default trackPeaksRoutes
