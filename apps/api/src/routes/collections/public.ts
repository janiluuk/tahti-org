// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { notifyPlaylistOfNewTrack } from '@tahti/db'
import {
  AddCollaborativeTrackSchema,
  CatalogTrackSearchQuerySchema,
  CatalogTrackSearchResponseSchema,
  CollectionPublicViewSchema,
  CollectionSubscriptionResponseSchema,
  SlugParamSchema,
  UsernameParamSchema,
  soundPlaybackKey,
  openApiBody,
  openApiResponse,
  parseRouteParams,
  openApiMediaResponse,
  openApiResponses,
  CollectionItemRowSchema,
} from '@tahti/shared'
import { requireAuth } from '../../plugins/auth.js'
import { config } from '../../config.js'
import { resolveCollectionCover } from '../../lib/collection-cover.js'
import { availableUserWhere } from '../../lib/listed-artist.js'
import { isUniqueConstraintError } from '../../lib/prisma-errors.js'
import { resolveGatedPlaybackUrl } from '../../lib/playback-url.js'
import { loadSoundEngagementCounts } from '../../lib/sound-engagement-counts.js'
import { trackArtistName } from '../../lib/safe-names.js'
import { isBlockedEitherWay } from '../../lib/user-blocks.js'
import {
  collectionItemInclude,
  safeUser,
  withSafeNames,
  linkReachableCollectionWhere,
  nextCollectionPosition,
  publicCollectionItemWhere,
  publicCollectionSoundWhere,
  sortCollectionItems,
  soundArtist,
  withTrackNumbers,
  zodError,
} from './helpers.js'
import {
  buildChannelSoundRssXml,
  buildRss,
  collectionRssItems,
  loadChannelSoundRssSource,
} from './rss.js'

/** The shared item include plus what a public track row shows: genre, the
 * waveform, the download flag and public totals. */
const publicCollectionItemInclude = {
  ...collectionItemInclude,
  sound: {
    select: {
      ...collectionItemInclude.sound.select,
      genre: true,
      genreCustom: true,
      peaks: true,
      downloadsEnabled: true,
    },
  },
} as const

export const publicCollectionRoutes: FastifyPluginAsync = async (fastify) => {
  // ── Public endpoints ────────────────────────────────────────────────────

  fastify.get(
    '/api/v1/collections/:slug',
    {
      schema: {
        tags: ['releases'],
        description: 'M23: public collection page payload',
        response: openApiResponse(CollectionPublicViewSchema, 'CollectionPublic'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { slug } = routeParams

      const col = await fastify.prisma.collection.findFirst({
        where: { slug, ...linkReachableCollectionWhere },
        include: {
          user: { select: { username: true, displayName: true } },
          items: {
            where: publicCollectionItemWhere,
            orderBy: { position: 'asc' },
            include: publicCollectionItemInclude,
          },
        },
      })
      if (!col) return reply.status(404).send({ error: 'Collection not found' })
      const soundIds = col.items
        .map((item) => item.sound?.id)
        .filter((id): id is string => Boolean(id))
      const countsFor = await loadSoundEngagementCounts(fastify.prisma, soundIds)

      // Track numbers follow the album order (position) of what a listener can
      // see, even when the display sort is by name or date.
      const ordered = sortCollectionItems(withTrackNumbers(col.items), col.trackSortMode)
      const viewerUserId = request.sessionUser?.id ?? null

      // Presign playback URLs for items with real Tahti audio — embed-only items have
      // no rawKey/flacKey/mp3Key and stay null, so the public page never tries to play them.
      // Purchase/subscriber gates run per viewer; never cache these URLs.
      const items = await Promise.all(
        ordered.map(async (unsafeItem) => {
          const colItem = withSafeNames(unsafeItem)
          if (!colItem.sound) return colItem
          const playbackKey = soundPlaybackKey(colItem.sound)
          const { url, gate } = await resolveGatedPlaybackUrl(fastify.prisma, {
            playbackKey,
            artistUserId: colItem.sound.channel.userId,
            accessMode: colItem.sound.accessMode,
            purchaseTierId: colItem.sound.purchaseTierId,
            viewerUserId,
          })
          const { channel, genre, genreCustom, ...soundRest } = colItem.sound
          return {
            ...colItem,
            sound: {
              ...soundRest,
              genre: genreCustom ?? genre,
              ...countsFor(colItem.sound.id),
              audioUrl: url,
              gate,
              channel: { slug: channel.slug },
              artist: soundArtist(colItem.sound),
            },
          }
        }),
      )

      return reply.send({
        ...col,
        user: safeUser(col.user),
        ...(await resolveCollectionCover(col)),
        items,
        links: {
          page: `${config.appUrl}/u/${col.user.username}/c/${col.slug}`,
          rss: `${config.apiUrl}/api/v1/collections/${col.slug}/rss.xml`,
        },
      })
    },
  )

  // POST /api/v1/collections/:slug/items — any logged-in user adds a track to a
  // collaborative public playlist. Distinct from the owner-only
  // /api/me/collections/:slug/items above: no ownership check on the sound
  // item (any public, READY track in the catalog), always appended at the end,
  // and gated on collection.collaborative rather than collection.userId.
  fastify.post(
    '/api/v1/collections/:slug/items',
    {
      preHandler: requireAuth,
      schema: {
        response: openApiResponses([
          { status: 201, schema: CollectionItemRowSchema, name: 'CollectionItemRow' },
        ]),
        tags: ['releases'],
        body: openApiBody(AddCollaborativeTrackSchema, 'AddCollaborativeTrack'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { slug } = routeParams
      const parsed = AddCollaborativeTrackSchema.safeParse(request.body)
      if (!parsed.success) return zodError(reply, parsed.error)
      const { soundId, note } = parsed.data
      const user = request.sessionUser!

      const col = await fastify.prisma.collection.findFirst({
        where: { slug, isPublic: true, collaborative: true, user: availableUserWhere },
        include: {
          user: { select: { id: true, username: true } },
        },
      })
      if (!col) return reply.status(404).send({ error: 'Collection not found' })
      // A block between the guest and the playlist's owner closes the
      // playlist to the guest. It reads as a missing playlist, so a block is
      // not announced.
      if (
        col.user.id !== user.id &&
        (await isBlockedEitherWay(fastify.prisma, col.user.id, user.id))
      ) {
        return reply.status(404).send({ error: 'Collection not found' })
      }

      const sound = await fastify.prisma.sound.findFirst({
        where: { id: soundId, ...publicCollectionSoundWhere },
        select: { id: true, title: true, bannerUrl: true },
      })
      if (!sound) return reply.status(400).send({ error: 'Track not found' })

      const existing = await fastify.prisma.collectionItem.findFirst({
        where: { collectionId: col.id, soundId },
        select: { id: true },
      })
      if (existing) return reply.status(409).send({ error: 'Already in this playlist' })

      try {
        const item = await fastify.prisma.collectionItem.create({
          data: {
            collectionId: col.id,
            soundId,
            position: await nextCollectionPosition(fastify.prisma, col.id),
            addedByUserId: user.id,
            addNote: note || null,
          },
        })
        await notifyPlaylistOfNewTrack(
          fastify.prisma,
          {
            id: col.id,
            slug: col.slug,
            name: col.name,
            ownerUsername: col.user.username,
            ownerUserId: col.user.id,
          },
          user,
          { title: sound.title, imageUrl: sound.bannerUrl },
        ).catch((err: unknown) => fastify.log.warn({ err }, 'playlist-add notification failed'))
        return reply.status(201).send(item)
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          return reply
            .status(409)
            .send({ error: 'Another track was added at the same time — please retry' })
        }
        throw err
      }
    },
  )

  // GET /api/v1/collections/:slug/subscribe — public: reports subscribed: false
  // when there's no session instead of 401ing, same as the sound-item like route.
  fastify.get(
    '/api/v1/collections/:slug/subscribe',
    {
      schema: {
        response: openApiResponse(CollectionSubscriptionResponseSchema, 'CollectionSubscription'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })

      const col = await fastify.prisma.collection.findFirst({
        where: { slug: routeParams.slug, ...linkReachableCollectionWhere },
        select: { id: true, _count: { select: { subscribers: true } } },
      })
      if (!col) return reply.status(404).send({ error: 'Collection not found' })

      const subscribed = request.sessionUser
        ? !!(await fastify.prisma.collectionSubscription.findUnique({
            where: {
              userId_collectionId: { userId: request.sessionUser.id, collectionId: col.id },
            },
            select: { userId: true },
          }))
        : false

      return reply.send({ subscribed, subscriberCount: col._count.subscribers })
    },
  )

  // POST /api/v1/collections/:slug/subscribe
  fastify.post(
    '/api/v1/collections/:slug/subscribe',
    {
      schema: {
        response: openApiResponse(CollectionSubscriptionResponseSchema, 'CollectionSubscription'),
      },
      preHandler: requireAuth,
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })

      const col = await fastify.prisma.collection.findFirst({
        where: { slug: routeParams.slug, ...linkReachableCollectionWhere },
        select: { id: true, userId: true },
      })
      if (!col) return reply.status(404).send({ error: 'Collection not found' })
      // A block either way stops a new subscription; it answers like a
      // missing collection so the block is not announced.
      if (
        col.userId !== request.sessionUser!.id &&
        (await isBlockedEitherWay(fastify.prisma, col.userId, request.sessionUser!.id))
      ) {
        return reply.status(404).send({ error: 'Collection not found' })
      }

      await fastify.prisma.collectionSubscription.upsert({
        where: {
          userId_collectionId: { userId: request.sessionUser!.id, collectionId: col.id },
        },
        create: { userId: request.sessionUser!.id, collectionId: col.id },
        update: {},
      })

      const subscriberCount = await fastify.prisma.collectionSubscription.count({
        where: { collectionId: col.id },
      })
      return reply.send({ subscribed: true, subscriberCount })
    },
  )

  // DELETE /api/v1/collections/:slug/subscribe
  fastify.delete(
    '/api/v1/collections/:slug/subscribe',
    {
      schema: {
        response: openApiResponse(CollectionSubscriptionResponseSchema, 'CollectionSubscription'),
      },
      preHandler: requireAuth,
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })

      const col = await fastify.prisma.collection.findFirst({
        where: { slug: routeParams.slug, ...linkReachableCollectionWhere },
        select: { id: true },
      })
      if (!col) return reply.status(404).send({ error: 'Collection not found' })

      await fastify.prisma.collectionSubscription.deleteMany({
        where: { userId: request.sessionUser!.id, collectionId: col.id },
      })

      const subscriberCount = await fastify.prisma.collectionSubscription.count({
        where: { collectionId: col.id },
      })
      return reply.send({ subscribed: false, subscriberCount })
    },
  )

  // GET /api/v1/search/tracks?q= — public catalog search, powers the "Add track"
  // picker on a collaborative playlist. Same isPublic+READY filter as every
  // other public track listing in the app.
  fastify.get(
    '/api/v1/search/tracks',
    {
      schema: {
        tags: ['releases'],
        response: openApiResponse(CatalogTrackSearchResponseSchema, 'CatalogTrackSearch'),
      },
    },
    async (request, reply) => {
      const parsedQuery = CatalogTrackSearchQuerySchema.safeParse(request.query)
      if (!parsedQuery.success) {
        return reply
          .status(400)
          .send({ error: parsedQuery.error.issues[0]?.message ?? 'Invalid query' })
      }
      const { q, offset = 0 } = parsedQuery.data
      const PAGE_SIZE = 20

      const items = await fastify.prisma.sound.findMany({
        where: {
          ...publicCollectionSoundWhere,
          ...(q ? { title: { contains: q, mode: 'insensitive' } } : {}),
        },
        orderBy: { createdAt: 'desc' },
        skip: offset,
        take: PAGE_SIZE + 1,
        select: {
          id: true,
          title: true,
          durationSec: true,
          artistName: true,
          channel: {
            select: { slug: true, user: { select: { username: true, displayName: true } } },
          },
        },
      })

      const hasMore = items.length > PAGE_SIZE
      const page = items.slice(0, PAGE_SIZE)

      return reply.send({
        tracks: page.map((item) => ({
          id: item.id,
          title: item.title,
          durationSec: item.durationSec,
          artistName: trackArtistName(item),
          channelSlug: item.channel.slug,
        })),
        hasMore,
      })
    },
  )

  // GET /api/v1/collections/:slug/rss.xml — collection RSS feed
  fastify.get(
    '/api/v1/collections/:slug/rss.xml',
    { schema: { response: openApiMediaResponse('application/rss+xml') } },
    async (request, reply) => {
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { slug } = routeParams

      const col = await fastify.prisma.collection.findFirst({
        where: { slug, ...linkReachableCollectionWhere },
        include: {
          user: { select: { username: true, displayName: true } },
          items: {
            where: publicCollectionItemWhere,
            orderBy: { position: 'asc' },
            include: collectionItemInclude,
          },
        },
      })
      if (!col) return reply.status(404).send({ error: 'Collection not found' })

      const xml = buildRss({
        title: col.name,
        description: col.description ?? `${col.name} by ${safeUser(col.user).displayName}`,
        link: `${config.appUrl}/u/${col.user.username}/c/${col.slug}`,
        items: collectionRssItems(
          sortCollectionItems(col.items, col.trackSortMode),
          col.user.username,
        ),
      })

      return reply.header('Content-Type', 'application/rss+xml; charset=utf-8').send(xml)
    },
  )

  // GET /api/v1/c/:slug/rss.xml — channel sound RSS feed
  fastify.get(
    '/api/v1/c/:slug/rss.xml',
    { schema: { response: openApiMediaResponse('application/rss+xml') } },
    async (request, reply) => {
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { slug } = routeParams

      const channel = await loadChannelSoundRssSource(fastify, slug)
      if (!channel) return reply.status(404).send({ error: 'Channel not found' })

      return reply
        .header('Content-Type', 'application/rss+xml; charset=utf-8')
        .send(buildChannelSoundRssXml(channel))
    },
  )

  // GET /api/v1/u/:username/rss.xml — artist sound RSS (podcast clients use @handle)
  fastify.get(
    '/api/v1/u/:username/rss.xml',
    { schema: { response: openApiMediaResponse('application/rss+xml') } },
    async (request, reply) => {
      const routeParams = parseRouteParams(UsernameParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { username } = routeParams

      const user = await fastify.prisma.user.findUnique({
        where: { username },
        select: { channel: { select: { slug: true } } },
      })
      if (!user?.channel) return reply.status(404).send({ error: 'Artist not found' })

      const channel = await loadChannelSoundRssSource(fastify, user.channel.slug)
      if (!channel) return reply.status(404).send({ error: 'Channel not found' })

      return reply
        .header('Content-Type', 'application/rss+xml; charset=utf-8')
        .send(buildChannelSoundRssXml(channel))
    },
  )
}
