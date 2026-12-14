// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import type { Prisma, PrismaClient } from '@tahti/db'
import {
  AdminEventSourcesResponseSchema,
  DISCORD_EVENTS_SOURCE,
  discordEventSourceIds,
  icsFeedUrls,
  icsSource,
  openApiResponse,
  type AdminEventSource,
} from '@tahti/shared'
import { requireBoard } from '../../plugins/auth.js'

type Stats = Pick<AdminEventSource, 'total' | 'upcoming' | 'lastImportedAt'>

async function statsFor(
  prisma: PrismaClient,
  where: Prisma.ArtistEventWhereInput,
  now: Date,
): Promise<Stats> {
  const [all, upcoming] = await Promise.all([
    prisma.artistEvent.aggregate({ where, _count: { _all: true }, _max: { createdAt: true } }),
    prisma.artistEvent.count({
      where: { AND: [where, { startAt: { gte: now }, status: { not: 'CANCELLED' } }] },
    }),
  ])
  return {
    total: all._count._all,
    upcoming,
    lastImportedAt: all._max.createdAt?.toISOString() ?? null,
  }
}

/** Every event import source: the city directories, the Discord servers and
 * channels and the calendar feeds that are set up, and any that imported
 * events before but no longer are. Calendar feeds show their host only,
 * since a feed URL can carry a private token. */
export async function listEventSources(
  prisma: PrismaClient,
  env: NodeJS.ProcessEnv = process.env,
  now = new Date(),
): Promise<AdminEventSource[]> {
  const tags = await prisma.artistEvent.groupBy({
    by: ['externalSource'],
    where: { externalSource: { not: null } },
  })
  const imported = tags.map((row) => row.externalSource!).sort()
  const sources: AdminEventSource[] = []

  for (const tag of imported) {
    if (tag === DISCORD_EVENTS_SOURCE || tag.startsWith('ics:')) continue
    sources.push({
      kind: 'directory',
      id: tag,
      label: tag,
      configured: true,
      ...(await statsFor(prisma, { externalSource: tag }, now)),
    })
  }

  const discord = discordEventSourceIds(env)
  for (const guild of discord.guilds) {
    sources.push({
      kind: 'discord-server',
      id: guild.guildId,
      label: guild.label,
      configured: true,
      ...(await statsFor(
        prisma,
        {
          externalSource: DISCORD_EVENTS_SOURCE,
          eventUrl: { startsWith: `https://discord.com/events/${guild.guildId}/` },
        },
        now,
      )),
    })
  }
  for (const channel of discord.channels) {
    sources.push({
      kind: 'discord-channel',
      id: channel.channelId,
      label: channel.label,
      configured: true,
      ...(await statsFor(
        prisma,
        {
          externalSource: DISCORD_EVENTS_SOURCE,
          eventUrl: { contains: `/${channel.channelId}/` },
        },
        now,
      )),
    })
  }

  const feeds = new Map(icsFeedUrls(env.EVENTS_ICS_FEEDS ?? '').map((url) => [icsSource(url), url]))
  const calendarTags = new Set([
    ...feeds.keys(),
    ...imported.filter((tag) => tag.startsWith('ics:')),
  ])
  for (const tag of [...calendarTags].sort()) {
    const url = feeds.get(tag)
    sources.push({
      kind: 'calendar',
      id: tag,
      label: url ? new URL(url).hostname.replace(/^www\./, '') : (tag.split(':')[1] ?? tag),
      configured: Boolean(url),
      ...(await statsFor(prisma, { externalSource: tag }, now)),
    })
  }

  return sources
}

const adminEventSourceRoutes: FastifyPluginAsync = async (fastify) => {
  // GET /api/admin/events/sources — where imported events come from and how
  // many each source brought in, for the board's Events page.
  fastify.get(
    '/api/admin/events/sources',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        description:
          'Event import sources (city directories, Discord servers and channels, calendar feeds) with how many events each imported and when it last added one.',
        response: openApiResponse(AdminEventSourcesResponseSchema, 'AdminEventSources'),
      },
    },
    async (_request, reply) => {
      return reply.send({ sources: await listEventSources(fastify.prisma) })
    },
  )
}

export default adminEventSourceRoutes
