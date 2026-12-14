// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import {
  AddCollectionItemSchema,
  ChannelSoundParamsSchema,
  CollectionListQuerySchema,
  CountSchema,
  CreateCollectionSchema,
  PatchCollectionSchema,
  ReorderCollectionSchema,
  ReorderCollectionProfileSchema,
  SlugParamSchema,
  openApiBody,
  openApiResponse,
  parseRouteParams,
  openApiNoContentResponse,
  ManagedCollectionListSchema,
  openApiResponses,
  ManagedCollectionSchema,
  CollectionItemRowSchema,
  CollectionItemsResponseSchema,
} from '@tahti/shared'
import { notifyPlaylistOfNewTrack } from '@tahti/db'
import { requireAuth } from '../../plugins/auth.js'
import { resolveCollectionCover } from '../../lib/collection-cover.js'
import { refreshCollectionCoverPalette } from '../../lib/collection-palette.js'
import { createCollection, defaultCollectionSlug } from '../../lib/create-collection.js'
import { isUniqueConstraintError } from '../../lib/prisma-errors.js'
import {
  addManagementPlayback,
  applyCollectionOrder,
  COLLECTION_MGMT_ITEMS_TAKE,
  collectionItemInclude,
  compactCollectionPositions,
  makeRoomAtPosition,
  nextCollectionPosition,
  withSafeNames,
  withTrackNumbers,
  zodError,
} from './helpers.js'
import { queueBackgroundVideoCopies } from '../../lib/background-video.js'

/** `releaseDate` is a calendar date: send it as `YYYY-MM-DD`, not a
 * midnight-UTC timestamp the editor's date input can't show. */
function withDateOnly<T extends { releaseDate: Date | null }>(
  col: T,
): Omit<T, 'releaseDate'> & { releaseDate: string | null } {
  return {
    ...col,
    releaseDate: col.releaseDate ? col.releaseDate.toISOString().slice(0, 10) : null,
  }
}

const meCollectionRoutes: FastifyPluginAsync = async (fastify) => {
  // ── Artist-facing management ─────────────────────────────────────────────

  fastify.get(
    '/api/me/collections',
    {
      preHandler: requireAuth,
      schema: {
        response: openApiResponse(ManagedCollectionListSchema, 'ManagedCollectionList'),
        tags: ['releases'],
        description: 'M23: list artist collections',
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const parsedQuery = CollectionListQuerySchema.safeParse(request.query)
      if (!parsedQuery.success) {
        return reply.status(400).send({
          error: parsedQuery.error.issues[0]?.message ?? 'Invalid query',
        })
      }
      const expand = parsedQuery.data.expand === 'items'
      // Cap expanded items so a large archive collection cannot unbounded-load
      // every row (+ cover work) for the whole list endpoint.
      const EXPAND_ITEMS_TAKE = 100
      const where = { userId: user.id }
      const orderBy = { createdAt: 'desc' as const }
      const cols = expand
        ? (
            await fastify.prisma.collection.findMany({
              where,
              orderBy,
              include: {
                items: {
                  orderBy: { position: 'asc' },
                  take: EXPAND_ITEMS_TAKE,
                  include: collectionItemInclude,
                },
                _count: { select: { items: true } },
              },
            })
          ).map((col) => ({
            ...col,
            items: withTrackNumbers(col.items.map((item) => withSafeNames(item))),
          }))
        : await fastify.prisma.collection.findMany({
            where,
            orderBy,
            include: { _count: { select: { items: true } } },
          })
      const withCovers = await Promise.all(
        cols.map(async (col) => ({ ...col, ...(await resolveCollectionCover(col)) })),
      )
      return reply.send(withCovers)
    },
  )

  // Dashboard tiles only need the total — avoids pulling every collection's
  // full record (GET /api/me/collections) just to read `.length`.
  fastify.get(
    '/api/me/collections/count',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['releases'],
        description: 'Total collection count for the dashboard overview',
        response: openApiResponse(CountSchema, 'CollectionCount'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const count = await fastify.prisma.collection.count({ where: { userId: user.id } })
      return reply.send({ count })
    },
  )

  // GET /api/me/collections/:slug — single collection with items (management view)
  fastify.get(
    '/api/me/collections/:slug',
    {
      schema: { response: openApiResponse(ManagedCollectionSchema, 'ManagedCollection') },
      preHandler: requireAuth,
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })

      const col = await fastify.prisma.collection.findFirst({
        where: { slug: routeParams.slug, userId: user.id },
        include: {
          items: {
            orderBy: { position: 'asc' },
            take: COLLECTION_MGMT_ITEMS_TAKE,
            include: collectionItemInclude,
          },
        },
      })
      if (!col) return reply.status(404).send({ error: 'Collection not found' })
      const managed = await addManagementPlayback(
        fastify,
        { ...withDateOnly(col), ...(await resolveCollectionCover(col)) },
        user.id,
      )
      return reply.send({ ...managed, items: withTrackNumbers(managed.items) })
    },
  )

  // PUT /api/me/collections/reorder — reorder profile grid by slug order
  fastify.put(
    '/api/me/collections/reorder',
    {
      preHandler: requireAuth,
      schema: {
        response: openApiNoContentResponse(),
        tags: ['releases'],
        body: openApiBody(ReorderCollectionProfileSchema, 'ReorderCollectionProfile'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const parsed = ReorderCollectionProfileSchema.safeParse(request.body)
      if (!parsed.success) return zodError(reply, parsed.error)
      const { slugs } = parsed.data

      const cols = await fastify.prisma.collection.findMany({
        where: { userId: user.id },
        select: { id: true, slug: true },
      })

      const slugToId = new Map(cols.map((c) => [c.slug, c.id]))
      const updates: Array<{ id: string; order: number }> = []
      for (let i = 0; i < slugs.length; i++) {
        const id = slugToId.get(slugs[i]!)
        if (id) updates.push({ id, order: i })
      }

      await fastify.prisma.$transaction(
        updates.map((u) =>
          fastify.prisma.collection.update({
            where: { id: u.id },
            data: { publicProfileOrder: u.order },
          }),
        ),
      )

      return reply.status(204).send()
    },
  )

  fastify.post(
    '/api/me/collections',
    {
      preHandler: requireAuth,
      schema: {
        response: openApiResponses([
          { status: 201, schema: ManagedCollectionSchema, name: 'ManagedCollection' },
        ]),
        tags: ['releases'],
        body: openApiBody(CreateCollectionSchema, 'CreateCollection'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const parsed = CreateCollectionSchema.safeParse(request.body)
      if (!parsed.success) return zodError(reply, parsed.error)
      const body = parsed.data

      const slug =
        body.slug
          ?.trim()
          .toLowerCase()
          .replace(/[^a-z0-9-]/g, '-') ?? defaultCollectionSlug(user.username, body.name)

      const type = body.type ?? 'CUSTOM'

      const existing = await fastify.prisma.collection.findUnique({ where: { slug } })
      if (existing) return reply.status(409).send({ error: 'Slug already taken' })

      try {
        const { collection } = await createCollection(fastify.prisma, {
          userId: user.id,
          slug,
          name: body.name,
          description: body.description?.trim() || null,
          type,
          style: body.style as never,
          isPublic: body.isPublic ?? (body.visibility ? body.visibility === 'PUBLIC' : true),
          coverUrl: body.coverUrl?.trim() || null,
          ...(body.visibility ? { visibility: body.visibility } : {}),
          ...(body.collaborative !== undefined ? { collaborative: body.collaborative } : {}),
          ...(body.genres ? { genres: body.genres } : {}),
          ...(body.releaseDate ? { releaseDate: new Date(`${body.releaseDate}T00:00:00Z`) } : {}),
        })
        return reply.status(201).send(withDateOnly(collection))
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          return reply.status(409).send({ error: 'Slug already taken' })
        }
        throw err
      }
    },
  )

  fastify.patch(
    '/api/me/collections/:slug',
    {
      preHandler: requireAuth,
      schema: {
        response: {
          ...openApiResponse(ManagedCollectionSchema, 'ManagedCollection'),
          ...openApiNoContentResponse(),
        },
        tags: ['releases'],
        body: openApiBody(PatchCollectionSchema, 'PatchCollection'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { slug } = routeParams
      const parsed = PatchCollectionSchema.safeParse(request.body)
      if (!parsed.success) return zodError(reply, parsed.error)
      const body = parsed.data

      const col = await fastify.prisma.collection.findFirst({
        where: { slug, userId: user.id },
        include: { artistGroup: { select: { id: true } } },
      })
      if (!col) return reply.status(404).send({ error: 'Collection not found' })
      if (col.artistGroup && body.collaborative) {
        return reply
          .status(409)
          .send({ error: 'A group playlist only takes tracks from group members' })
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const data: Record<string, any> = {}
      if (body.name !== undefined) data.name = body.name
      if (body.description !== undefined) data.description = body.description
      if (body.style !== undefined) data.style = body.style
      if (body.trackSortMode !== undefined) data.trackSortMode = body.trackSortMode
      if (body.isPublic !== undefined) data.isPublic = body.isPublic
      if (body.isFeatured !== undefined) data.isFeatured = body.isFeatured
      if (body.collaborative !== undefined) data.collaborative = body.collaborative
      if (body.coverUrl !== undefined) {
        data.coverUrl = body.coverUrl?.trim() || null
        // Switching to a directly-set (possibly external) URL invalidates any
        // previously uploaded cover's object key — coverUrl becomes the source
        // of truth again until the next upload sets coverKey.
        data.coverKey = null
      }

      if (body.releaseDate !== undefined) {
        data.releaseDate = body.releaseDate ? new Date(`${body.releaseDate}T00:00:00Z`) : null
      }
      if (body.genres !== undefined) data.genres = body.genres
      if (body.backdropUrl !== undefined) data.backdropUrl = body.backdropUrl
      if (body.visibility !== undefined) {
        data.visibility = body.visibility
        if (body.isPublic === undefined) data.isPublic = body.visibility === 'PUBLIC'
      }
      // The gallery lives on the same row, so details and backdrop save in
      // one update: either both are stored or neither is.
      if (body.gallery) {
        const { galleryMode, slideshowImages, videoBackgroundUrl } = body.gallery
        if (galleryMode !== undefined) data.galleryMode = galleryMode
        if (slideshowImages !== undefined) data.slideshowImages = slideshowImages
        if (videoBackgroundUrl !== undefined) data.videoBackgroundUrl = videoBackgroundUrl
      }

      const updated = await fastify.prisma.collection.update({ where: { id: col.id }, data })
      for (const [next, previous] of [
        [updated.videoBackgroundUrl, col.videoBackgroundUrl],
        [updated.backdropUrl, col.backdropUrl],
      ]) {
        await queueBackgroundVideoCopies(next, previous, user).catch((e) =>
          fastify.log.warn(e, 'background video copies not queued'),
        )
      }
      if (body.coverUrl !== undefined && updated.coverUrl) {
        refreshCollectionCoverPalette(fastify.prisma, updated.id, updated.coverUrl)
      }
      return reply.send(withDateOnly(updated))
    },
  )

  fastify.delete(
    '/api/me/collections/:slug',
    { preHandler: requireAuth, schema: { response: openApiNoContentResponse() } },
    async (request, reply) => {
      const user = request.sessionUser!
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { slug } = routeParams

      const col = await fastify.prisma.collection.findFirst({
        where: { slug, userId: user.id },
        include: { artistGroup: { select: { id: true } } },
      })
      if (!col) return reply.status(404).send({ error: 'Collection not found' })
      if (col.artistGroup) {
        return reply
          .status(409)
          .send({ error: 'This playlist belongs to a group. Delete the group instead.' })
      }
      await fastify.prisma.collection.delete({ where: { id: col.id } })
      return reply.status(204).send()
    },
  )

  // POST /api/me/collections/:slug/items — add sound item or release
  fastify.post(
    '/api/me/collections/:slug/items',
    {
      preHandler: requireAuth,
      schema: {
        response: openApiResponses([
          { status: 201, schema: CollectionItemRowSchema, name: 'CollectionItemRow' },
        ]),
        tags: ['releases'],
        body: openApiBody(AddCollectionItemSchema, 'AddCollectionItem'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { slug } = routeParams
      const parsed = AddCollectionItemSchema.safeParse(request.body)
      if (!parsed.success) return zodError(reply, parsed.error)
      const body = parsed.data

      const col = await fastify.prisma.collection.findFirst({
        where: { slug, userId: user.id },
      })
      if (!col) return reply.status(404).send({ error: 'Collection not found' })

      // Title of what was added, when listeners may see it — private tracks
      // stay off the public collection, so nobody is told about them.
      let announceTitle: string | null = null
      let announceImageUrl: string | null = null

      if (body.soundId) {
        // Own tracks (any visibility) or anyone's public track — this is the
        // "save a track I'm listening to" path, not just the uploader managing
        // their own sound.
        const sound = await fastify.prisma.sound.findFirst({
          where: {
            id: body.soundId,
            status: 'READY',
            OR: [{ channel: { userId: user.id } }, { isPublic: true }],
          },
        })
        if (!sound) {
          const ownPending = await fastify.prisma.sound.findFirst({
            where: {
              id: body.soundId,
              channel: { userId: user.id },
              status: { in: ['PENDING', 'PROCESSING'] },
            },
            select: { id: true },
          })
          if (ownPending) {
            return reply.status(409).send({
              error: 'This track is still processing. Add it once it is ready.',
              code: 'SOUND_NOT_READY',
            })
          }
          return reply.status(400).send({ error: 'Sound item not found' })
        }
        if (sound.isPublic) {
          announceTitle = sound.title
          announceImageUrl = sound.bannerUrl
        }
      }

      if (body.releaseId) {
        const release = await fastify.prisma.release.findFirst({
          where: { id: body.releaseId, userId: user.id, state: 'PUBLISHED' },
        })
        if (!release) return reply.status(400).send({ error: 'Published release not found' })
        announceTitle = release.title
        announceImageUrl = release.artworkUrl
      }

      if (body.soundId || body.releaseId) {
        const existing = await fastify.prisma.collectionItem.findFirst({
          where: {
            collectionId: col.id,
            ...(body.soundId ? { soundId: body.soundId } : { releaseId: body.releaseId }),
          },
          select: { id: true },
        })
        if (existing) return reply.status(409).send({ error: 'Already in this playlist' })
      }

      try {
        const item = await fastify.prisma.$transaction(async (tx) => {
          const position = body.position ?? (await nextCollectionPosition(tx, col.id))
          if (body.position !== undefined) await makeRoomAtPosition(tx, col.id, position)
          const created = await tx.collectionItem.create({
            data: {
              collectionId: col.id,
              soundId: body.soundId ?? null,
              releaseId: body.releaseId ?? null,
              position,
            },
          })
          if (body.position === undefined) return created
          // An insert position past the end would leave a gap.
          await compactCollectionPositions(tx, col.id)
          return tx.collectionItem.findUniqueOrThrow({ where: { id: created.id } })
        })
        if (announceTitle) {
          await notifyPlaylistOfNewTrack(
            fastify.prisma,
            {
              id: col.id,
              slug: col.slug,
              name: col.name,
              ownerUsername: user.username,
              ownerUserId: user.id,
            },
            user,
            { title: announceTitle, imageUrl: announceImageUrl },
          ).catch((err: unknown) => fastify.log.warn({ err }, 'playlist-add notification failed'))
        }
        return reply.status(201).send(item)
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          return reply
            .status(409)
            .send({ error: 'Another item was added at the same time — please retry' })
        }
        throw err
      }
    },
  )

  // PUT /api/me/collections/:slug/reorder — M23 drag reorder
  fastify.put(
    '/api/me/collections/:slug/reorder',
    {
      preHandler: requireAuth,
      schema: {
        response: openApiResponse(CollectionItemsResponseSchema, 'CollectionItems'),
        tags: ['releases'],
        body: openApiBody(ReorderCollectionSchema, 'ReorderCollection'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { slug } = routeParams
      const parsed = ReorderCollectionSchema.safeParse(request.body)
      if (!parsed.success) return zodError(reply, parsed.error)
      const itemIds = parsed.data.itemIds

      const col = await fastify.prisma.collection.findFirst({
        where: { slug, userId: user.id },
        select: { id: true },
      })
      if (!col) return reply.status(404).send({ error: 'Collection not found' })

      if (!(await applyCollectionOrder(fastify.prisma, col.id, itemIds))) {
        return reply.status(400).send({ error: 'itemIds must match collection items exactly' })
      }

      const items = await fastify.prisma.collectionItem.findMany({
        where: { collectionId: col.id },
        orderBy: { position: 'asc' },
        take: COLLECTION_MGMT_ITEMS_TAKE,
        include: collectionItemInclude,
      })
      return reply.send({ items: withTrackNumbers(items.map((item) => withSafeNames(item))) })
    },
  )

  // DELETE /api/me/collections/:slug/items/:itemId
  fastify.delete(
    '/api/me/collections/:slug/items/:itemId',
    { preHandler: requireAuth, schema: { response: openApiNoContentResponse() } },
    async (request, reply) => {
      const user = request.sessionUser!
      const routeParams = parseRouteParams(ChannelSoundParamsSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { slug, itemId } = routeParams

      const col = await fastify.prisma.collection.findFirst({
        where: { slug, userId: user.id },
      })
      if (!col) return reply.status(404).send({ error: 'Collection not found' })

      await fastify.prisma.$transaction(async (tx) => {
        const removed = await tx.collectionItem.deleteMany({
          where: { id: itemId, collectionId: col.id },
        })
        if (removed.count > 0) await compactCollectionPositions(tx, col.id)
      })
      return reply.status(204).send()
    },
  )
}

export default meCollectionRoutes
