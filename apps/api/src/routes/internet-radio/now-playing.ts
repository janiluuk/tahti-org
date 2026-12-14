// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { createHash } from 'node:crypto'
import {
  InternetRadioComingUpSchema,
  InternetRadioNowPlayingQuerySchema,
  InternetRadioHistorySchema,
  InternetRadioNowPlayingSchema,
  fetchNowPlaying,
  fetchProgrammeGuide,
  hasProgrammeGuide,
  openApiResponse,
  parserForUrl,
} from '@tahti/shared'
import { recordInternetRadioPlay } from '@tahti/db'
import { getCachedJson } from '../../lib/json-cache.js'

// One fetch per station per 20 seconds, however many listeners ask — the
// same cadence Radio Helsinki's own player polls its feed at.
const CACHE_SECONDS = 20
const HISTORY_LIMIT = 30
// Schedules change a few times a day: one fetch per station per half hour.
const GUIDE_CACHE_SECONDS = 30 * 60
const GUIDE_SHOWN = 8

const internetRadioNowPlayingRoute: FastifyPluginAsync = async (fastify) => {
  // Public (no auth) — what a catalog station is playing, read from the
  // station's own programme page. Only pages on hosts we have a parser for
  // are ever fetched, so this cannot be pointed at an arbitrary address.
  fastify.get(
    '/api/v1/internet-radio/now-playing',
    {
      schema: {
        tags: ['internet-radio'],
        description: 'Current programme and track of a radio station, from its programme page',
        response: openApiResponse(InternetRadioNowPlayingSchema, 'InternetRadioNowPlaying'),
      },
    },
    async (request, reply) => {
      const parsed = InternetRadioNowPlayingQuerySchema.safeParse(request.query)
      if (!parsed.success) {
        return reply.status(400).send({ error: 'A station programme url is required' })
      }
      const { url } = parsed.data
      if (!url.startsWith('https://') || !parserForUrl(url)) {
        return reply.status(404).send({ error: 'No now-playing source for this station' })
      }

      const key = createHash('sha256').update(url).digest('hex').slice(0, 32)
      const nowPlaying = await getCachedJson(
        `internet-radio:now-playing:${key}`,
        CACHE_SECONDS,
        async () => {
          const fresh = (await fetchNowPlaying(url)) ?? { title: null, artist: null }
          await recordInternetRadioPlay(fastify.prisma, url, fresh).catch(() => false)
          return fresh
        },
      )
      reply.header('Cache-Control', `public, max-age=${CACHE_SECONDS}`)
      return reply.send(nowPlaying)
    },
  )

  // Public — what a station's programme page reported over the last week,
  // newest first. Same parsable-host rule as now-playing.
  fastify.get(
    '/api/v1/internet-radio/history',
    {
      schema: {
        tags: ['internet-radio'],
        description: 'Recently played tracks of a radio station, from its programme page',
        response: openApiResponse(InternetRadioHistorySchema, 'InternetRadioHistory'),
      },
    },
    async (request, reply) => {
      const parsed = InternetRadioNowPlayingQuerySchema.safeParse(request.query)
      if (!parsed.success) {
        return reply.status(400).send({ error: 'A station programme url is required' })
      }
      const { url } = parsed.data
      if (!url.startsWith('https://') || !parserForUrl(url)) {
        return reply.status(404).send({ error: 'No history for this station' })
      }
      const rows = await fastify.prisma.internetRadioPlay.findMany({
        where: { programmingUrl: url },
        orderBy: { playedAt: 'desc' },
        take: HISTORY_LIMIT,
        select: { title: true, artist: true, playedAt: true },
      })
      reply.header('Cache-Control', `public, max-age=${CACHE_SECONDS}`)
      return reply.send({
        plays: rows.map((row) => ({ ...row, playedAt: row.playedAt.toISOString() })),
      })
    },
  )

  // Public — the station's next programmes, from its own schedule feed.
  // Only stations with a known feed answer; the rest get 404.
  fastify.get(
    '/api/v1/internet-radio/coming-up',
    {
      schema: {
        tags: ['internet-radio'],
        description: 'Upcoming programmes of a radio station, from its own schedule feed',
        response: openApiResponse(InternetRadioComingUpSchema, 'InternetRadioComingUp'),
      },
    },
    async (request, reply) => {
      const parsed = InternetRadioNowPlayingQuerySchema.safeParse(request.query)
      if (!parsed.success) {
        return reply.status(400).send({ error: 'A station programme url is required' })
      }
      const { url } = parsed.data
      if (!url.startsWith('https://') || !hasProgrammeGuide(url)) {
        return reply.status(404).send({ error: 'No programme guide for this station' })
      }
      const key = createHash('sha256').update(url).digest('hex').slice(0, 32)
      const programmes = await getCachedJson(
        `internet-radio:coming-up:${key}`,
        GUIDE_CACHE_SECONDS,
        () => fetchProgrammeGuide(url),
      )
      const now = Date.now()
      reply.header('Cache-Control', 'public, max-age=300')
      return reply.send({
        programmes: programmes
          .filter((programme) => new Date(programme.endsAt ?? programme.startsAt).getTime() > now)
          .slice(0, GUIDE_SHOWN),
      })
    },
  )
}

export default internetRadioNowPlayingRoute
