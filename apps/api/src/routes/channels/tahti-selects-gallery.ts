// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import {
  TAHTI_SELECTS_EXCLUDED_USERNAMES,
  TAHTI_SELECTS_SLUG,
  TahtiSelectsGalleryResponseSchema,
  openApiResponse,
} from '@tahti/shared'
import { getCachedJson } from '../../lib/json-cache.js'
import { availableUserWhere } from '../../lib/listed-artist.js'
import { toGatedGalleryItem, type GallerySoundRow } from '../../lib/playback-url.js'
import { selectVariedSoundIds } from '../../lib/varied-picks.js'

/** Below this many curated picks the gallery is topped up for display (not
 * saved to the rotation) so the widget always has a selection to show. */
const GALLERY_MIN_ITEMS = 5
const GALLERY_TOP_UP_TO = 10

/** Generated SVG covers print the artist's name on the art; the widget shows
 * the default artwork for those instead. */
function withoutTextCover<T extends { bannerUrl: string | null }>(sound: T): T {
  return sound.bannerUrl?.toLowerCase().endsWith('.svg') ? { ...sound, bannerUrl: null } : sound
}

const gallerySoundSelect = {
  id: true,
  title: true,
  artistName: true,
  bannerUrl: true,
  durationSec: true,
  mp3Key: true,
  flacKey: true,
  accessMode: true,
  purchaseTierId: true,
  peaks: true,
  channelId: true,
  channel: {
    select: {
      slug: true,
      userId: true,
      user: { select: { username: true, displayName: true } },
    },
  },
} as const

const tahtiSelectsGalleryRoute: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/v1/tahti-selects/gallery',
    {
      schema: {
        tags: ['channel'],
        description:
          'Discover → Tahti Selects gallery: the current curated-rotation tracks, topped up from other artists when the rotation is short',
        response: openApiResponse(TahtiSelectsGalleryResponseSchema, 'TahtiSelectsGallery'),
      },
    },
    async (request, reply) => {
      const cached = await getCachedJson('tahti-selects:gallery', 60, async () => {
        const channel = await fastify.prisma.channel.findUnique({
          where: { slug: TAHTI_SELECTS_SLUG },
          select: { id: true },
        })
        if (!channel) return { items: [] as GallerySoundRow[] }

        const rows = await fastify.prisma.curatedRotationItem.findMany({
          where: {
            channelId: channel.id,
            sound: {
              isPublic: true,
              status: 'READY',
              channel: {
                user: {
                  ...availableUserWhere,
                  username: { notIn: [...TAHTI_SELECTS_EXCLUDED_USERNAMES] },
                },
              },
            },
          },
          orderBy: { position: 'asc' },
          select: { sound: { select: gallerySoundSelect } },
        })
        const curated = rows.map(({ sound }) => sound)
        if (curated.length >= GALLERY_MIN_ITEMS) {
          return {
            items: curated.map(({ channelId: _channelId, ...sound }) => withoutTextCover(sound)),
          }
        }

        const fillIds = await selectVariedSoundIds(fastify.prisma, {
          limit: GALLERY_TOP_UP_TO - curated.length,
          excludedSoundIds: curated.map((sound) => sound.id),
          excludedUsernames: TAHTI_SELECTS_EXCLUDED_USERNAMES,
          excludedChannelIds: [channel.id, ...curated.map((sound) => sound.channelId)],
        })
        const fillRows = await fastify.prisma.sound.findMany({
          where: { id: { in: fillIds } },
          select: gallerySoundSelect,
        })
        const fillById = new Map(fillRows.map((sound) => [sound.id, sound]))
        const fill = fillIds.flatMap((id) => {
          const sound = fillById.get(id)
          return sound ? [sound] : []
        })
        return {
          items: [...curated, ...fill].map(({ channelId: _channelId, ...sound }) =>
            withoutTextCover(sound),
          ),
        }
      })

      const viewerUserId = request.sessionUser?.id ?? null
      const items = await Promise.all(
        cached.items.map((item) => toGatedGalleryItem(fastify.prisma, item, viewerUserId)),
      )

      return reply.send({ items })
    },
  )
}

export default tahtiSelectsGalleryRoute
