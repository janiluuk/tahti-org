// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import type { Prisma } from '@tahti/db'
import { nanoid } from 'nanoid'
import { requireAuth } from '../../plugins/auth.js'
import { isUniqueConstraintError } from '../../lib/prisma-errors.js'
import {
  buildReleaseExportPack,
  catalogPatchFromBody,
  releaseCatalogSelect,
} from '../../lib/release-catalog.js'
import {
  IdParamSchema,
  computeReleaseChecklist,
  CreateReleaseSchema,
  MeReleaseDetailSchema,
  MeReleaseListQuerySchema,
  MeReleasePagedListSchema,
  PatchReleaseSchema,
  ReleaseCatalogViewSchema,
  ReleaseImportBodySchema,
  ReleaseImportResultSchema,
  ReleaseVisualPatchSchema,
  openApiBody,
  openApiResponse,
  openApiResponses,
  parseRouteParams,
} from '@tahti/shared'
import { notifyFollowersOfNewRelease } from '@tahti/db'
import { resolveReleaseArtworkUrl } from '../../lib/release-artwork.js'
import { serializeReleaseTrackStem } from '../../lib/release-track-stems.js'
import { parseReleaseImportCsv } from '../../lib/release-import.js'
import { queueReleaseSocialPost } from '../../lib/social-post.js'
import { auditLog } from '../../lib/audit.js'
import { recordMentions } from '../../lib/mentions.js'
import { presignedGetUrl } from '../../lib/minio.js'
import { handlerValidatedBody } from '../../lib/handler-validated-body.js'
import { heldReleaseTrackTitles } from '../../lib/rights-gate.js'

function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)
}

function zodError(
  reply: { status: (n: number) => { send: (b: unknown) => unknown } },
  err: {
    issues: Array<{ message?: string }>
  },
) {
  return reply.status(400).send({ error: err.issues[0]?.message ?? 'Invalid request body' })
}

// Shared between the list and by-id routes so both return the identical
// shape (artworkUrl resolved, track audioUrl presigned, checklist computed).
const meReleaseSelect = {
  id: true,
  title: true,
  type: true,
  state: true,
  releaseDate: true,
  description: true,
  artworkUrl: true,
  artworkKey: true,
  genre: true,
  genreCustom: true,
  smartLinkSlug: true,
  smartLinkViewCount: true,
  smartLinkTargets: true,
  upc: true,
  musicbrainzReleaseId: true,
  musicbrainzArtistId: true,
  discogsReleaseId: true,
  pLine: true,
  cLine: true,
  labelImprint: true,
  credits: true,
  revelatorStatus: true,
  revelatorId: true,
  visualPreset: true,
  colorSchemeJson: true,
  paletteJson: true,
  slideshowImages: true,
  galleryMode: true,
  galleryAudioReactive: true,
  pinnedAt: true,
  showPoweredByFooter: true,
  tracks: {
    orderBy: { position: 'asc' as const },
    select: {
      id: true,
      position: true,
      title: true,
      isrc: true,
      status: true,
      genre: true,
      genreCustom: true,
      durationSec: true,
      streamKey: true,
      sourceKey: true,
      credits: true,
      fingerprintMatch: true,
      soundId: true,
      stems: {
        orderBy: { role: 'asc' as const },
        select: {
          id: true,
          role: true,
          status: true,
          durationSec: true,
          sourceKey: true,
          streamKey: true,
          createdAt: true,
        },
      },
    },
  },
  _count: { select: { tracks: true } },
} satisfies Prisma.ReleaseSelect

type MeReleaseRow = Prisma.ReleaseGetPayload<{ select: typeof meReleaseSelect }>

async function serializeMeRelease(r: MeReleaseRow, artistName: string) {
  const artworkUrl = await resolveReleaseArtworkUrl(r)
  return {
    ...r,
    artistName,
    artworkUrl,
    tracks: await Promise.all(
      r.tracks.map(async ({ streamKey, sourceKey, stems, ...track }) => {
        const key = streamKey ?? sourceKey
        return {
          ...track,
          audioUrl: key ? await presignedGetUrl(key, 60 * 60) : null,
          stems: await Promise.all(stems.map((stem) => serializeReleaseTrackStem(stem))),
        }
      }),
    ),
    checklist: computeReleaseChecklist(r),
  }
}

const meReleaseRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/me/releases',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['releases'],
        response: openApiResponse(MeReleasePagedListSchema, 'MeReleasePagedList'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const parsedQuery = MeReleaseListQuerySchema.safeParse(request.query)
      if (!parsedQuery.success) {
        return reply
          .status(400)
          .send({ error: parsedQuery.error.issues[0]?.message ?? 'Invalid query' })
      }
      const { page, limit } = parsedQuery.data

      const [total, releases] = await Promise.all([
        fastify.prisma.release.count({ where: { userId: user.id } }),
        fastify.prisma.release.findMany({
          where: { userId: user.id },
          orderBy: { releaseDate: 'desc' },
          skip: (page - 1) * limit,
          take: limit,
          select: meReleaseSelect,
        }),
      ])
      return reply.send({
        page,
        limit,
        total,
        releases: await Promise.all(releases.map((r) => serializeMeRelease(r, user.displayName))),
      })
    },
  )

  fastify.get(
    '/api/me/releases/:id',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['releases'],
        response: openApiResponse(MeReleaseDetailSchema, 'MeReleaseDetail'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id } = routeParams

      const release = await fastify.prisma.release.findFirst({
        where: { id, userId: user.id },
        select: meReleaseSelect,
      })
      if (!release) return reply.status(404).send({ error: 'Release not found' })

      return reply.send(await serializeMeRelease(release, user.displayName))
    },
  )

  fastify.post(
    '/api/me/releases',
    {
      ...handlerValidatedBody,
      preHandler: requireAuth,
      schema: {
        body: openApiBody(CreateReleaseSchema, 'CreateRelease'),
        tags: ['releases'],
        response: openApiResponses([
          { status: 201, schema: MeReleaseDetailSchema, name: 'MeReleaseDetail' },
        ]),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const parsed = CreateReleaseSchema.safeParse(request.body)
      if (!parsed.success) return zodError(reply, parsed.error)
      const body = parsed.data

      if (Number.isNaN(body.releaseDate.getTime())) {
        return reply.status(400).send({ error: 'Invalid releaseDate' })
      }

      const baseSlug = `${user.username}-${slugify(body.title)}`
      let smartLinkSlug = baseSlug
      for (let i = 0; i < 5; i++) {
        const clash = await fastify.prisma.release.findUnique({ where: { smartLinkSlug } })
        if (!clash) break
        smartLinkSlug = `${baseSlug}-${nanoid(6)}`
      }

      const tracks = (body.tracks ?? []).slice(0, 50)
      try {
        const release = await fastify.prisma.release.create({
          data: {
            userId: user.id,
            title: body.title,
            type: body.type,
            releaseDate: body.releaseDate,
            description: body.description ?? null,
            artworkUrl: body.artworkUrl ?? null,
            genre: body.genre ?? null,
            genreCustom: body.genreCustom ?? null,
            smartLinkSlug,
            tracks: {
              create: tracks.map((t, i) => ({
                position: i + 1,
                title: t.title,
                durationSec: t.durationSec ?? null,
                soundId: t.soundId ?? null,
                genre: t.genre ?? body.genre ?? null,
                genreCustom: t.genre ? (t.genreCustom ?? null) : (body.genreCustom ?? null),
                subGenres: t.subGenres ?? [],
                tags: t.tags ?? [],
                bpm: t.bpm ?? null,
                musicalKey: t.musicalKey ?? null,
                mixVersion: t.mixVersion ?? null,
              })),
            },
          },
          include: { tracks: { orderBy: { position: 'asc' } } },
        })

        return reply.status(201).send(release)
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          return reply
            .status(409)
            .send({ error: 'A release with this smart link already exists — try again' })
        }
        throw err
      }
    },
  )

  fastify.patch(
    '/api/me/releases/:id',
    {
      ...handlerValidatedBody,
      preHandler: requireAuth,
      schema: {
        body: openApiBody(PatchReleaseSchema, 'PatchRelease'),
        tags: ['releases'],
        response: openApiResponse(MeReleaseDetailSchema, 'MeReleaseDetail'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id } = routeParams
      const parsed = PatchReleaseSchema.safeParse(request.body)
      if (!parsed.success) return zodError(reply, parsed.error)
      const body = parsed.data

      const existing = await fastify.prisma.release.findFirst({
        where: { id, userId: user.id },
        include: { _count: { select: { tracks: true } } },
      })
      if (!existing) return reply.status(404).send({ error: 'Release not found' })

      const data: {
        state?: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED'
        publishedAt?: Date | null
        smartLinkTargets?: Record<string, string>
        description?: string | null
        releaseDate?: Date
        pinnedAt?: Date | null
        showPoweredByFooter?: boolean
      } = {}

      if (body.smartLinkTargets !== undefined) {
        data.smartLinkTargets = body.smartLinkTargets ?? {}
      }
      if (body.description !== undefined) {
        data.description = body.description || null
      }
      if (body.releaseDate !== undefined) {
        data.releaseDate = body.releaseDate
      }
      if (body.pinned !== undefined) {
        data.pinnedAt = body.pinned ? new Date() : null
      }
      if (body.showPoweredByFooter !== undefined) {
        data.showPoweredByFooter = body.showPoweredByFooter
      }

      if (body.state) {
        if (body.state === 'PUBLISHED' && existing._count.tracks < 1) {
          return reply.status(400).send({ error: 'Add at least one track before publishing' })
        }
        if (body.state === 'PUBLISHED' && existing.state !== 'PUBLISHED') {
          const held = await heldReleaseTrackTitles(fastify.prisma, id)
          if (held.length > 0) {
            return reply.status(409).send({
              error: `Not published: ${held.map((title) => `"${title}"`).join(', ')} matches a recording that is already out. Ask the board to review it.`,
              code: 'RIGHTS_HELD',
            })
          }
        }
        data.state = body.state
        data.publishedAt = body.state === 'PUBLISHED' ? new Date() : null
      }

      const release = await fastify.prisma.release.update({
        where: { id },
        data,
        include: { tracks: { orderBy: { position: 'asc' } } },
      })

      if (body.state === 'PUBLISHED' && existing.state !== 'PUBLISHED') {
        void auditLog(fastify.prisma, {
          action: 'RELEASE_PUBLISH',
          actorId: user.id,
          targetId: id,
          meta: { title: release.title },
        })
        queueReleaseSocialPost(fastify.prisma, user.id, id).catch((err: unknown) =>
          request.log.warn({ err, releaseId: id }, 'social post enqueue failed'),
        )
        // Followers' /feed + inbox: only when the artist is opted into Tahti Radio.
        void (async () => {
          const channel = await fastify.prisma.channel.findUnique({
            where: { userId: user.id },
            select: { metaStreamOptOut: true },
          })
          if (!channel || channel.metaStreamOptOut) return
          await notifyFollowersOfNewRelease(
            fastify.prisma,
            { id: user.id, username: user.username, displayName: user.displayName },
            {
              title: release.title,
              smartLinkSlug: release.smartLinkSlug,
              imageUrl: existing.artworkUrl,
            },
          )
        })().catch((err: unknown) =>
          request.log.warn({ err, releaseId: id }, 'release feed announce failed'),
        )
      }

      // Drafts stay private, so their mentions wait until the release is published.
      const descriptionNowPublic =
        release.state === 'PUBLISHED' &&
        (body.description !== undefined || existing.state !== 'PUBLISHED')
      if (descriptionNowPublic && release.description) {
        recordMentions(fastify.prisma, user.id, release.description, 'RELEASE', id).catch((e) =>
          fastify.log.warn(e, 'mention record failed'),
        )
      }

      return reply.send(release)
    },
  )

  fastify.get(
    '/api/me/releases/:id/catalog',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['releases'],
        response: openApiResponse(ReleaseCatalogViewSchema, 'ReleaseCatalog'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id } = routeParams

      const release = await fastify.prisma.release.findFirst({
        where: { id, userId: user.id },
        select: releaseCatalogSelect,
      })
      if (!release) return reply.status(404).send({ error: 'Release not found' })

      const checklist = computeReleaseChecklist(release)
      return reply.send({ ...release, checklist })
    },
  )

  fastify.patch(
    '/api/me/releases/:id/catalog',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['releases'],
        response: openApiResponse(ReleaseCatalogViewSchema, 'ReleaseCatalog'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id } = routeParams

      const existing = await fastify.prisma.release.findFirst({
        where: { id, userId: user.id },
        select: { id: true },
      })
      if (!existing) return reply.status(404).send({ error: 'Release not found' })

      const patch = catalogPatchFromBody(request.body)
      if (!patch.ok) return reply.status(400).send({ error: patch.error })

      const release = await fastify.prisma.release.update({
        where: { id },
        data: patch.data,
        select: releaseCatalogSelect,
      })
      return reply.send({
        ...release,
        checklist: computeReleaseChecklist(release),
      })
    },
  )

  fastify.get(
    '/api/me/releases/:id/export.json',
    { preHandler: requireAuth },
    async (request, reply) => {
      const user = request.sessionUser!
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id } = routeParams

      const release = await fastify.prisma.release.findFirst({
        where: { id, userId: user.id },
        select: {
          ...releaseCatalogSelect,
          user: { select: { username: true, displayName: true } },
        },
      })
      if (!release) return reply.status(404).send({ error: 'Release not found' })

      return reply
        .header(
          'Content-Disposition',
          `attachment; filename="release-${release.smartLinkSlug}.json"`,
        )
        .send(buildReleaseExportPack(release))
    },
  )

  fastify.post(
    '/api/me/releases/import',
    {
      ...handlerValidatedBody,
      preHandler: requireAuth,
      schema: {
        body: openApiBody(ReleaseImportBodySchema, 'ReleaseImportBody'),
        tags: ['releases'],
        description: 'M12: bulk import releases from CSV (one row per track)',
        response: openApiResponse(ReleaseImportResultSchema, 'ReleaseImportResult'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const parsed = ReleaseImportBodySchema.safeParse(request.body)
      if (!parsed.success) return zodError(reply, parsed.error)

      const { groups, errors } = parseReleaseImportCsv(parsed.data.csv)
      if (groups.length === 0) {
        return reply.status(400).send({
          error: errors[0] ?? 'No valid rows in CSV',
        })
      }
      if (groups.length > 100) {
        return reply.status(400).send({ error: 'Maximum 100 releases per import' })
      }

      const releaseIds: string[] = []
      let skipped = 0

      for (const trackRows of groups) {
        const head = trackRows[0]!
        const baseSlug = `${user.username}-${slugify(head.releaseTitle)}`
        let smartLinkSlug = baseSlug
        for (let i = 0; i < 5; i++) {
          const clash = await fastify.prisma.release.findUnique({ where: { smartLinkSlug } })
          if (!clash) break
          smartLinkSlug = `${baseSlug}-${nanoid(6)}`
        }

        try {
          const release = await fastify.prisma.release.create({
            data: {
              userId: user.id,
              title: head.releaseTitle,
              type: head.type,
              releaseDate: head.releaseDate,
              description: head.description ?? null,
              upc: head.upc ?? null,
              smartLinkSlug,
              state: 'DRAFT',
              tracks: {
                create: trackRows.slice(0, 50).map((t, i) => ({
                  position: i + 1,
                  title: t.trackTitle,
                  isrc: t.isrc ?? null,
                })),
              },
            },
          })
          releaseIds.push(release.id)
        } catch {
          skipped++
          errors.push(`Failed to create release "${head.releaseTitle}"`)
        }
      }

      return reply.send({
        created: releaseIds.length,
        skipped,
        releaseIds,
        errors,
      })
    },
  )
  // M31: PLAT-071/074 — release visual preset + color scheme
  fastify.patch(
    '/api/me/releases/:id/visual',
    {
      ...handlerValidatedBody,
      schema: {
        body: openApiBody(ReleaseVisualPatchSchema, 'ReleaseVisualPatch'),
      },
      preHandler: requireAuth,
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id } = routeParams

      const parsed = ReleaseVisualPatchSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }

      const existing = await fastify.prisma.release.findFirst({
        where: { id, userId: user.id },
        select: { id: true },
      })
      if (!existing) return reply.status(404).send({ error: 'Release not found' })

      const updated = await fastify.prisma.release.update({
        where: { id },
        data: {
          ...(parsed.data.visualPreset !== undefined
            ? { visualPreset: parsed.data.visualPreset }
            : {}),
          ...(parsed.data.colorScheme !== undefined
            ? {
                colorSchemeJson: parsed.data.colorScheme
                  ? JSON.stringify(parsed.data.colorScheme)
                  : null,
              }
            : {}),
          ...(parsed.data.slideshowImages !== undefined
            ? { slideshowImages: parsed.data.slideshowImages }
            : {}),
          ...(parsed.data.galleryMode !== undefined
            ? { galleryMode: parsed.data.galleryMode }
            : {}),
          ...(parsed.data.galleryAudioReactive !== undefined
            ? { galleryAudioReactive: parsed.data.galleryAudioReactive }
            : {}),
        },
        select: {
          visualPreset: true,
          colorSchemeJson: true,
          paletteJson: true,
          slideshowImages: true,
          galleryMode: true,
          galleryAudioReactive: true,
        },
      })
      return reply.send(updated)
    },
  )
}

export default meReleaseRoutes
