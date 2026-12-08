// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { actorDisplayName, aiDjStationPool, type PrismaClient } from '@tahti/db'
import {
  SlugParamSchema,
  SongRequestCreateSchema,
  SongRequestListSchema,
  SongRequestViewSchema,
  StationLibraryQuerySchema,
  StationLibrarySchema,
  cleanTrackTitle,
  openApiBody,
  openApiResponse,
  parseRouteParams,
} from '@tahti/shared'
import { requireAuth } from '../../plugins/auth.js'

/** Open requests per listener per station, and requests per listener per day. */
const MAX_OPEN_PER_LISTENER = 1
const MAX_PER_DAY = 5

async function requestableStation(prisma: PrismaClient, slug: string) {
  const settings = await prisma.aiDjSettings.findUnique({ where: { id: 'global' } })
  if (!settings?.enabled || !settings.stationSlugs.includes(slug)) return null
  const station = await prisma.channel.findUnique({
    where: { slug },
    select: { id: true, slug: true },
  })
  if (!station) return null
  return { station, requestsOpen: settings.requestsOpen }
}

const songRequestRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/channels/:slug/request-library',
    { schema: { response: openApiResponse(StationLibrarySchema, 'StationLibrary') } },
    async (request, reply) => {
      const params = parseRouteParams(SlugParamSchema, request.params)
      if (!params) return reply.status(400).send({ error: 'Invalid path parameters' })
      const query = StationLibraryQuerySchema.safeParse(request.query)
      if (!query.success) return reply.status(400).send({ error: 'Invalid query' })
      const found = await requestableStation(fastify.prisma, params.slug)
      if (!found) return reply.send({ requestsOpen: false, tracks: [] })
      const needle = query.data.q?.toLowerCase()
      const tracks = (await aiDjStationPool(fastify.prisma, found.station))
        .filter((t) => !t.artistOptedOut)
        .map((t) => ({
          id: t.id,
          title: cleanTrackTitle(t.title, { artistName: t.artistName }),
          artistName: t.artistName,
          durationSec: t.durationSec,
        }))
        .filter(
          (t) =>
            !needle ||
            t.title.toLowerCase().includes(needle) ||
            t.artistName.toLowerCase().includes(needle),
        )
        .slice(0, query.data.limit)
      return reply.send({ requestsOpen: found.requestsOpen, tracks })
    },
  )

  fastify.post(
    '/api/channels/:slug/song-requests',
    {
      preHandler: requireAuth,
      schema: {
        body: openApiBody(SongRequestCreateSchema, 'SongRequestCreate'),
        response: { 201: openApiResponse(SongRequestViewSchema, 'SongRequest')[200] },
      },
    },
    async (request, reply) => {
      const params = parseRouteParams(SlugParamSchema, request.params)
      if (!params) return reply.status(400).send({ error: 'Invalid path parameters' })
      const parsed = SongRequestCreateSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: parsed.error.issues[0]?.message ?? 'Invalid request' })
      }
      const found = await requestableStation(fastify.prisma, params.slug)
      if (!found?.requestsOpen) {
        return reply.status(409).send({ error: 'This station is not taking requests right now' })
      }
      const userId = request.sessionUser!.id
      const [open, today] = await Promise.all([
        fastify.prisma.songRequest.count({
          where: {
            channelId: found.station.id,
            requesterId: userId,
            status: { in: ['PENDING', 'SCHEDULED'] },
          },
        }),
        fastify.prisma.songRequest.count({
          where: {
            requesterId: userId,
            createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
          },
        }),
      ])
      if (open >= MAX_OPEN_PER_LISTENER) {
        return reply.status(409).send({ error: 'Your last request has not played yet' })
      }
      if (today >= MAX_PER_DAY) {
        return reply.status(429).send({ error: 'That is the most requests for today' })
      }
      const track = (await aiDjStationPool(fastify.prisma, found.station)).find(
        (t) => t.id === parsed.data.soundId && !t.artistOptedOut,
      )
      if (!track)
        return reply.status(404).send({ error: 'That track is not in this station’s library' })
      const user = await fastify.prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { username: true, displayName: true },
      })
      const created = await fastify.prisma.songRequest.create({
        data: {
          channelId: found.station.id,
          soundId: track.id,
          requesterId: userId,
          requesterName: actorDisplayName(user),
          message: parsed.data.message || null,
        },
      })
      return reply.status(201).send({
        id: created.id,
        soundId: track.id,
        soundTitle: cleanTrackTitle(track.title, { artistName: track.artistName }),
        artistName: track.artistName,
        requesterName: created.requesterName,
        message: created.message,
        status: created.status,
        createdAt: created.createdAt,
      })
    },
  )

  fastify.get(
    '/api/me/song-requests',
    {
      preHandler: requireAuth,
      schema: { response: openApiResponse(SongRequestListSchema, 'SongRequestList') },
    },
    async (request, reply) => {
      const rows = await fastify.prisma.songRequest.findMany({
        where: { requesterId: request.sessionUser!.id },
        orderBy: { createdAt: 'desc' },
        take: 20,
      })
      const sounds = await fastify.prisma.sound.findMany({
        where: { id: { in: rows.map((r) => r.soundId) } },
        select: { id: true, title: true, artistName: true },
      })
      const byId = new Map(sounds.map((s) => [s.id, s]))
      return reply.send({
        requests: rows.map((r) => {
          const sound = byId.get(r.soundId)
          return {
            id: r.id,
            soundId: r.soundId,
            soundTitle: sound
              ? cleanTrackTitle(sound.title, { artistName: sound.artistName })
              : 'Removed track',
            artistName: sound?.artistName ?? null,
            requesterName: r.requesterName,
            message: r.message,
            status: r.status,
            createdAt: r.createdAt,
          }
        }),
      })
    },
  )
}

export default songRequestRoutes
