// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import type { Prisma } from '@tahti/db'
import { Prisma as PrismaNS } from '@tahti/db'
import {
  SOUND_CONTENT_TYPES,
  AdminFileAudioResponseSchema,
  AdminFilesBulkDeleteResponseSchema,
  AdminFilesBulkDeleteSchema,
  AdminFilesBulkPatchResponseSchema,
  AdminFilesBulkPatchSchema,
  AdminFilesFacetsResponseSchema,
  AdminFilesListResponseSchema,
  soundPlaybackKey,
  openApiBody,
  openApiResponse,
  openApiNoContentResponse,
  OkResponseSchema,
  AdminFilePatchSchema,
} from '@tahti/shared'
import { handlerValidatedBody } from '../../lib/handler-validated-body.js'
import { requireBoard } from '../../plugins/auth.js'
import { auditLog } from '../../lib/audit.js'
import { notifyOfBoardRemoval } from '../../lib/board-removal-notice.js'
import { presignedGetUrl } from '../../lib/minio.js'
import { trackArtistName } from '../../lib/safe-names.js'

const DEFAULT_LIMIT = 50
const MAX_LIMIT = 100

function splitCsv(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return []
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

function encodeCursor(createdAt: Date, id: string): string {
  return Buffer.from(`${createdAt.toISOString()}|${id}`, 'utf8').toString('base64url')
}

function decodeCursor(raw: string): { createdAt: Date; id: string } | null {
  try {
    const decoded = Buffer.from(raw, 'base64url').toString('utf8')
    const [iso, id] = decoded.split('|')
    if (!iso || !id) return null
    const createdAt = new Date(iso)
    if (Number.isNaN(createdAt.getTime())) return null
    return { createdAt, id }
  } catch {
    return null
  }
}

const adminFilesRoutes: FastifyPluginAsync = async (fastify) => {
  // Facets for multi-select filters (users with files, distinct genres, types).
  fastify.get(
    '/api/admin/files/facets',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        description: 'Filter facets for the board-wide sound file browser',
        response: openApiResponse(AdminFilesFacetsResponseSchema, 'AdminFilesFacets'),
      },
    },
    async (_request, reply) => {
      const [users, genreRows, customRows] = await Promise.all([
        fastify.prisma.user.findMany({
          where: { channel: { sounds: { some: {} } } },
          orderBy: { displayName: 'asc' },
          take: 500,
          select: { id: true, username: true, displayName: true },
        }),
        fastify.prisma.sound.findMany({
          where: { genre: { not: null } },
          distinct: ['genre'],
          select: { genre: true },
          take: 200,
        }),
        fastify.prisma.sound.findMany({
          where: { genreCustom: { not: null } },
          distinct: ['genreCustom'],
          select: { genreCustom: true },
          take: 200,
        }),
      ])

      const genres = [
        ...new Set([
          ...genreRows.map((r) => r.genre).filter(Boolean),
          ...customRows.map((r) => r.genreCustom).filter(Boolean),
        ] as string[]),
      ].sort((a, b) => a.localeCompare(b))

      return reply.send({
        users,
        genres,
        contentTypes: [...SOUND_CONTENT_TYPES],
      })
    },
  )

  // Paginated cross-user sound browser.
  fastify.get(
    '/api/admin/files',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        description: 'List sound files across all users with multi-filters',
        response: openApiResponse(AdminFilesListResponseSchema, 'AdminFilesList'),
      },
    },
    async (request, reply) => {
      const q = request.query as Record<string, unknown>
      const userIds = splitCsv(q.userIds)
      const genres = splitCsv(q.genres)
      const contentTypes = splitCsv(q.contentTypes).filter((t) =>
        (SOUND_CONTENT_TYPES as readonly string[]).includes(t),
      )
      const search = typeof q.q === 'string' ? q.q.trim().slice(0, 120) : ''
      const limitRaw = typeof q.limit === 'string' ? Number(q.limit) : DEFAULT_LIMIT
      const limit = Number.isFinite(limitRaw)
        ? Math.min(MAX_LIMIT, Math.max(1, Math.floor(limitRaw)))
        : DEFAULT_LIMIT
      const cursor = typeof q.cursor === 'string' && q.cursor ? decodeCursor(q.cursor) : null

      const and: Prisma.SoundWhereInput[] = []

      if (userIds.length > 0) {
        and.push({ channel: { userId: { in: userIds } } })
      }
      if (contentTypes.length > 0) {
        and.push({
          contentType: { in: contentTypes as (typeof SOUND_CONTENT_TYPES)[number][] },
        })
      }
      if (genres.length > 0) {
        and.push({
          OR: [{ genre: { in: genres } }, { genreCustom: { in: genres } }],
        })
      }
      if (search) {
        and.push({
          OR: [
            { title: { contains: search, mode: 'insensitive' } },
            { artistName: { contains: search, mode: 'insensitive' } },
            {
              channel: {
                user: {
                  OR: [
                    { displayName: { contains: search, mode: 'insensitive' } },
                    { username: { contains: search, mode: 'insensitive' } },
                  ],
                },
              },
            },
          ],
        })
      }

      const cursorClause: Prisma.SoundWhereInput | null = cursor
        ? {
            OR: [
              { createdAt: { lt: cursor.createdAt } },
              { createdAt: cursor.createdAt, id: { lt: cursor.id } },
            ],
          }
        : null

      const filterWhere: Prisma.SoundWhereInput = and.length > 0 ? { AND: and } : {}
      const where: Prisma.SoundWhereInput =
        and.length > 0 || cursorClause
          ? { AND: [...and, ...(cursorClause ? [cursorClause] : [])] }
          : {}

      const [total, rows] = await Promise.all([
        fastify.prisma.sound.count({ where: filterWhere }),
        fastify.prisma.sound.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: limit + 1,
          select: {
            id: true,
            title: true,
            artistName: true,
            genre: true,
            genreCustom: true,
            contentType: true,
            status: true,
            isPublic: true,
            durationSec: true,
            fileSizeBytes: true,
            sourceFormat: true,
            bannerUrl: true,
            createdAt: true,
            channel: {
              select: {
                slug: true,
                user: { select: { id: true, username: true, displayName: true } },
              },
            },
            _count: { select: { versions: true } },
          },
        }),
      ])

      const page = rows.slice(0, limit)
      const hasMore = rows.length > limit
      const last = page[page.length - 1]
      const nextCursor = hasMore && last ? encodeCursor(last.createdAt, last.id) : null

      return reply.send({
        total,
        nextCursor,
        items: page.map((item) => ({
          id: item.id,
          title: item.title,
          artistName: trackArtistName(item),
          genre: item.genre,
          genreCustom: item.genreCustom,
          contentType: item.contentType,
          status: item.status,
          isPublic: item.isPublic,
          durationSec: item.durationSec,
          sizeBytes: item.fileSizeBytes != null ? Number(item.fileSizeBytes) : null,
          format: item.sourceFormat,
          bannerUrl: item.bannerUrl,
          createdAt: item.createdAt.toISOString(),
          channelSlug: item.channel.slug,
          userId: item.channel.user.id,
          username: item.channel.user.username,
          displayName: item.channel.user.displayName,
          revisionCount: item._count.versions,
        })),
      })
    },
  )

  // Presigned audio for in-browser preview / row progress playback.
  fastify.get(
    '/api/admin/files/:id/audio',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        description: 'Presigned playback URL for an sound file (board preview)',
        response: openApiResponse(AdminFileAudioResponseSchema, 'AdminFileAudio'),
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      const item = await fastify.prisma.sound.findUnique({
        where: { id },
        select: {
          id: true,
          title: true,
          artistName: true,
          bannerUrl: true,
          durationSec: true,
          mp3Key: true,
          flacKey: true,
          channel: {
            select: { slug: true, user: { select: { username: true, displayName: true } } },
          },
        },
      })
      if (!item) return reply.status(404).send({ error: 'Sound item not found' })

      const key = soundPlaybackKey(item)
      const audioUrl = key ? await presignedGetUrl(key, 3600) : null
      return reply.send({
        audioUrl,
        title: item.title,
        artistName: trackArtistName(item),
        channelSlug: item.channel.slug,
        bannerUrl: item.bannerUrl,
        durationSec: item.durationSec,
      })
    },
  )

  // Bulk assign genre / type / visibility / license to selected ids.
  fastify.patch(
    '/api/admin/files/bulk',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        description: 'Bulk-patch metadata on selected sound files',
        body: openApiBody(AdminFilesBulkPatchSchema, 'AdminFilesBulkPatchBody'),
        response: openApiResponse(AdminFilesBulkPatchResponseSchema, 'AdminFilesBulkPatch'),
      },
    },
    async (request, reply) => {
      const actor = request.sessionUser!
      const parsed = AdminFilesBulkPatchSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: parsed.error.issues[0]?.message ?? 'Invalid request' })
      }

      const { ids, ...fields } = parsed.data
      const data: Prisma.SoundUpdateManyMutationInput = {}
      if (fields.genre !== undefined) data.genre = fields.genre
      if (fields.genreCustom !== undefined) data.genreCustom = fields.genreCustom
      if (fields.contentType !== undefined) data.contentType = fields.contentType
      if (fields.isPublic !== undefined) data.isPublic = fields.isPublic
      if (fields.license !== undefined) data.license = fields.license

      if (Object.keys(data).length === 0) {
        return reply.status(400).send({ error: 'No fields to update' })
      }

      const result = await fastify.prisma.sound.updateMany({
        where: { id: { in: ids } },
        data,
      })

      await auditLog(fastify.prisma, {
        action: 'SOUND_METADATA_ADMIN_EDIT',
        actorId: actor.id,
        targetId: ids[0]!,
        meta: { ids, fields: Object.keys(data), updated: result.count, via: 'files-browser-bulk' },
      })

      return reply.send({ updated: result.count })
    },
  )

  // Bulk delete of selected ids. POST, not DELETE: the ids travel in the body.
  fastify.post(
    '/api/admin/files/bulk-delete',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        description: 'Delete selected sound files; reports the ids that could not be deleted',
        body: openApiBody(AdminFilesBulkDeleteSchema, 'AdminFilesBulkDeleteBody'),
        response: openApiResponse(AdminFilesBulkDeleteResponseSchema, 'AdminFilesBulkDelete'),
      },
    },
    async (request, reply) => {
      const actor = request.sessionUser!
      const parsed = AdminFilesBulkDeleteSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: parsed.error.issues[0]?.message ?? 'Invalid request' })
      }
      const ids = [...new Set(parsed.data.ids)]

      const found = await fastify.prisma.sound.findMany({
        where: { id: { in: ids } },
        select: { id: true, title: true, channel: { select: { slug: true, userId: true } } },
      })
      const byId = new Map(found.map((item) => [item.id, item]))

      const deleted: Array<{ id: string; title: string; slug: string }> = []
      const failed: Array<{ id: string; error: string }> = []
      // One at a time, like the single delete: a linked Mixcloud upload blocks
      // that one item and must not roll back the rest.
      for (const id of ids) {
        const item = byId.get(id)
        if (!item) {
          failed.push({ id, error: 'Sound item not found' })
          continue
        }
        try {
          await fastify.prisma.sound.delete({ where: { id } })
          deleted.push({ id, title: item.title, slug: item.channel.slug })
          await notifyOfBoardRemoval(
            fastify.prisma,
            {
              ownerId: item.channel.userId,
              actorId: actor.id,
              title: `The board removed "${item.title}"`,
              titleFi: `Hallitus poisti kappaleen "${item.title}"`,
              url: '/studio/sounds',
            },
            request.log,
          )
        } catch (err) {
          if (err instanceof PrismaNS.PrismaClientKnownRequestError && err.code === 'P2003') {
            failed.push({
              id,
              error: 'This item has a linked Mixcloud upload — disconnect that first, then delete.',
            })
            continue
          }
          if (err instanceof PrismaNS.PrismaClientKnownRequestError && err.code === 'P2025') {
            failed.push({ id, error: 'Sound item not found' })
            continue
          }
          throw err
        }
      }

      if (deleted.length > 0) {
        await auditLog(fastify.prisma, {
          action: 'SOUND_METADATA_ADMIN_EDIT',
          actorId: actor.id,
          targetId: deleted[0]!.id,
          meta: { deleted, via: 'files-browser-bulk-delete' },
        })
      }

      return reply.send({ deleted: deleted.length, failed })
    },
  )

  // Single-item metadata patch (edit modal).
  fastify.patch(
    '/api/admin/files/:id',
    {
      preHandler: requireBoard,
      ...handlerValidatedBody,
      schema: {
        body: openApiBody(AdminFilePatchSchema, 'AdminFilePatchBody'),
        response: openApiResponse(OkResponseSchema, 'Ok'),
        tags: ['admin'],
        description: 'Patch one sound file by id (board)',
      },
    },
    async (request, reply) => {
      const actor = request.sessionUser!
      const { id } = request.params as { id: string }
      const body = (request.body ?? {}) as Record<string, unknown>

      const item = await fastify.prisma.sound.findUnique({
        where: { id },
        select: { id: true, title: true, channel: { select: { slug: true } } },
      })
      if (!item) return reply.status(404).send({ error: 'Sound item not found' })

      const data: Prisma.SoundUpdateInput = {}
      if (typeof body.title === 'string') {
        const t = body.title.trim()
        if (!t) return reply.status(400).send({ error: 'title cannot be empty' })
        data.title = t.slice(0, 200)
      }
      if (body.genre !== undefined) {
        data.genre = typeof body.genre === 'string' ? body.genre || null : null
      }
      if (body.genreCustom !== undefined) {
        data.genreCustom = typeof body.genreCustom === 'string' ? body.genreCustom || null : null
      }
      if (
        typeof body.contentType === 'string' &&
        (SOUND_CONTENT_TYPES as readonly string[]).includes(body.contentType)
      ) {
        data.contentType = body.contentType as (typeof SOUND_CONTENT_TYPES)[number]
      }
      if (typeof body.isPublic === 'boolean') data.isPublic = body.isPublic

      if (Object.keys(data).length === 0) {
        return reply.status(400).send({ error: 'No fields to update' })
      }

      await fastify.prisma.sound.update({ where: { id }, data })
      await auditLog(fastify.prisma, {
        action: 'SOUND_METADATA_ADMIN_EDIT',
        actorId: actor.id,
        targetId: id,
        meta: {
          slug: item.channel.slug,
          previousTitle: item.title,
          fields: Object.keys(data),
          via: 'files-browser',
        },
      })
      return reply.send({ ok: true })
    },
  )

  fastify.delete(
    '/api/admin/files/:id',
    {
      preHandler: requireBoard,
      schema: {
        response: openApiNoContentResponse(),
        tags: ['admin'],
        description: 'Delete an sound file (board)',
      },
    },
    async (request, reply) => {
      const actor = request.sessionUser!
      const { id } = request.params as { id: string }
      const item = await fastify.prisma.sound.findUnique({
        where: { id },
        select: { id: true, title: true, channel: { select: { slug: true, userId: true } } },
      })
      if (!item) return reply.status(404).send({ error: 'Sound item not found' })

      try {
        await fastify.prisma.sound.delete({ where: { id } })
      } catch (err) {
        if (err instanceof PrismaNS.PrismaClientKnownRequestError && err.code === 'P2003') {
          return reply.status(409).send({
            error: 'This item has a linked Mixcloud upload — disconnect that first, then delete.',
          })
        }
        throw err
      }

      await auditLog(fastify.prisma, {
        action: 'SOUND_METADATA_ADMIN_EDIT',
        actorId: actor.id,
        targetId: id,
        meta: {
          slug: item.channel.slug,
          title: item.title,
          via: 'files-browser-delete',
          deleted: true,
        },
      })
      await notifyOfBoardRemoval(
        fastify.prisma,
        {
          ownerId: item.channel.userId,
          actorId: actor.id,
          title: `The board removed "${item.title}"`,
          titleFi: `Hallitus poisti kappaleen "${item.title}"`,
          url: '/studio/sounds',
        },
        request.log,
      )
      return reply.status(204).send()
    },
  )
}

export default adminFilesRoutes
