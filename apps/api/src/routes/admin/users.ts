// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { notifyUserOfBoardAccountChange, type Prisma } from '@tahti/db'
import { computeEngagementUnits } from '@tahti/ledger'
import {
  AdminUserDetailSchema,
  AdminUserListQuerySchema,
  AdminUserListResponseSchema,
  AdminUserPatchSchema,
  AdminUserSuspendSchema,
  CsvExportBodySchema,
  IdParamSchema,
  AccountDeletionResultSchema,
  openApiBody,
  openApiResponse,
  openApiResponses,
  parseRouteParams,
  safeDisplayName,
} from '@tahti/shared'
import { requireBoard } from '../../plugins/auth.js'
import { executeAccountDeletion } from '../../lib/account-deletion.js'
import { auditLog, auditUserTierChange } from '../../lib/audit.js'
import { sendCsv } from '../../lib/csv.js'
import { revokeAllSessions } from '../../lib/session.js'
import { sendAccountReinstatedEmail, sendAccountSuspendedEmail } from '../../lib/email.js'
import { config } from '../../config.js'

async function fetchUserDetail(prisma: Parameters<typeof computeEngagementUnits>[0], id: string) {
  const user = await prisma.user.findUnique({
    where: { id },
    select: {
      id: true,
      email: true,
      username: true,
      displayName: true,
      tier: true,
      isMember: true,
      isBoard: true,
      memberNumber: true,
      memberSince: true,
      suspendedAt: true,
      suspendReason: true,
      stripeConnectChargesEnabled: true,
      channel: {
        select: {
          id: true,
          slug: true,
          state: true,
          goneLiveAt: true,
          totalLiveHours: true,
          metaStreamOptOut: true,
          channelKind: true,
        },
      },
      _count: { select: { fanSubsAsArtist: { where: { state: 'ACTIVE' } } } },
    },
  })
  if (!user) return null

  const year = new Date().getUTCFullYear()
  const unitsMap = await engagementUnitsMap(prisma, year)

  return {
    ...user,
    engagementUnitsYtd: unitsMap.get(user.id) ?? 0,
    fanSubscriptionsAsArtist: user._count.fanSubsAsArtist,
  }
}

async function engagementUnitsMap(
  prisma: Parameters<typeof computeEngagementUnits>[0],
  year: number,
): Promise<Map<string, number>> {
  const rows = await computeEngagementUnits(prisma, year)
  return new Map(rows.map((r) => [r.userId, r.units]))
}

function buildUserWhere(query: {
  tier?: 'FREE' | 'ARTIST' | 'STUDIO'
  isMember?: boolean
  isBoard?: boolean
  channelState?: 'LIVE' | 'OFFLINE'
  role?: 'BOARD' | 'ARTIST' | 'LISTENER'
  search?: string
}): Prisma.UserWhereInput {
  const where: Prisma.UserWhereInput = {}
  const and: Prisma.UserWhereInput[] = []
  // Same split as the web's account role: board first, then anyone with an
  // artist tier or a channel, else listener.
  if (query.role === 'BOARD') and.push({ isBoard: true })
  if (query.role === 'ARTIST') {
    and.push({ isBoard: false })
    and.push({ OR: [{ tier: { in: ['ARTIST', 'STUDIO'] } }, { channel: { isNot: null } }] })
  }
  if (query.role === 'LISTENER') {
    and.push({ isBoard: false, tier: 'FREE', channel: { is: null } })
  }
  if (query.tier) where.tier = query.tier
  if (query.isMember !== undefined) where.isMember = query.isMember
  if (query.isBoard !== undefined) where.isBoard = query.isBoard
  if (query.channelState) {
    and.push({ channel: { state: query.channelState } })
  }
  if (query.search) {
    const q = query.search
    where.OR = [
      { displayName: { contains: q, mode: 'insensitive' } },
      { email: { contains: q, mode: 'insensitive' } },
      { username: { contains: q, mode: 'insensitive' } },
    ]
  }
  if (and.length > 0) where.AND = and
  return where
}

const TIER_LABELS: Record<string, string> = { FREE: 'Free', ARTIST: 'Artist', STUDIO: 'Studio' }
const TIER_LABELS_FI: Record<string, string> = {
  FREE: 'Ilmainen',
  ARTIST: 'Artisti',
  STUDIO: 'Studio',
}

const adminUsersRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/admin/users',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        description: 'M21-B: paginated user directory',
        response: openApiResponse(AdminUserListResponseSchema, 'AdminUserList'),
      },
    },
    async (request, reply) => {
      const parsed = AdminUserListQuerySchema.safeParse(request.query)
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message ?? 'Invalid query',
        })
      }
      const { page, limit, sort, order, ...filters } = parsed.data
      const where = buildUserWhere(filters)
      const year = new Date().getUTCFullYear()
      const unitsMap = await engagementUnitsMap(fastify.prisma, year)

      const orderBy: Prisma.UserOrderByWithRelationInput =
        sort === 'displayName'
          ? { displayName: order }
          : sort === 'createdAt'
            ? { createdAt: order }
            : { memberNumber: order }

      const [total, users] = await Promise.all([
        fastify.prisma.user.count({ where }),
        fastify.prisma.user.findMany({
          where,
          orderBy,
          skip: (page - 1) * limit,
          take: limit,
          select: {
            id: true,
            memberNumber: true,
            displayName: true,
            email: true,
            username: true,
            avatarUrl: true,
            tier: true,
            isMember: true,
            isBoard: true,
            suspendedAt: true,
            memberSince: true,
            channel: { select: { state: true } },
            storageQuota: { select: { usedBytes: true } },
          },
        }),
      ])

      return reply.send({
        page,
        limit,
        total,
        users: users.map((u) => ({
          id: u.id,
          memberNumber: u.memberNumber,
          displayName: u.displayName,
          email: u.email,
          username: u.username,
          avatarUrl: u.avatarUrl,
          tier: u.tier,
          isMember: u.isMember,
          isBoard: u.isBoard,
          suspendedAt: u.suspendedAt,
          channelState: u.channel?.state ?? null,
          memberSince: u.memberSince,
          engagementUnitsYtd: unitsMap.get(u.id) ?? 0,
          storageUsedMB: Math.round(Number(u.storageQuota?.usedBytes ?? 0) / (1024 * 1024)),
        })),
      })
    },
  )

  fastify.get(
    '/api/admin/users/export.csv',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        response: openApiResponse(CsvExportBodySchema, 'CsvExportBody'),
      },
    },
    async (request, reply) => {
      const parsed = AdminUserListQuerySchema.safeParse(request.query)
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message ?? 'Invalid query',
        })
      }
      const { sort, order, ...filters } = parsed.data
      const where = buildUserWhere(filters)
      const year = new Date().getUTCFullYear()
      const unitsMap = await engagementUnitsMap(fastify.prisma, year)

      const orderBy: Prisma.UserOrderByWithRelationInput =
        sort === 'displayName'
          ? { displayName: order }
          : sort === 'createdAt'
            ? { createdAt: order }
            : { memberNumber: order }

      const users = await fastify.prisma.user.findMany({
        where,
        orderBy,
        take: 10_000,
        select: {
          memberNumber: true,
          displayName: true,
          email: true,
          username: true,
          tier: true,
          isMember: true,
          isBoard: true,
          suspendedAt: true,
          memberSince: true,
          channel: { select: { state: true } },
          id: true,
        },
      })

      const date = new Date().toISOString().slice(0, 10)
      return sendCsv(
        reply,
        `tahti-users-${date}.csv`,
        [
          'memberNumber',
          'displayName',
          'email',
          'username',
          'tier',
          'isMember',
          'isBoard',
          'channelState',
          'memberSince',
          'engagementUnitsYtd',
          'suspendedAt',
        ],
        users.map((u) => [
          u.memberNumber ?? '',
          u.displayName,
          u.email,
          u.username,
          u.tier,
          u.isMember ? 'yes' : 'no',
          u.isBoard ? 'yes' : 'no',
          u.channel?.state ?? '',
          u.memberSince?.toISOString() ?? '',
          unitsMap.get(u.id) ?? 0,
          u.suspendedAt?.toISOString() ?? '',
        ]),
      )
    },
  )

  fastify.get(
    '/api/admin/users/:id',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        response: openApiResponse(AdminUserDetailSchema, 'AdminUserDetail'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id } = routeParams

      const detail = await fetchUserDetail(fastify.prisma, id)
      if (!detail) return reply.status(404).send({ error: 'User not found' })
      return reply.send(detail)
    },
  )

  fastify.patch(
    '/api/admin/users/:id',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        body: openApiBody(AdminUserPatchSchema, 'AdminUserPatch'),
        response: openApiResponse(AdminUserDetailSchema, 'AdminUserDetail'),
      },
    },
    async (request, reply) => {
      const actor = request.sessionUser!
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id } = routeParams

      const parsed = AdminUserPatchSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message ?? 'Invalid body',
        })
      }

      const existing = await fastify.prisma.user.findUnique({
        where: { id },
        select: { isBoard: true, isMember: true, memberSince: true, tier: true },
      })
      if (!existing) return reply.status(404).send({ error: 'User not found' })

      const data = parsed.data
      if (data.isBoard !== undefined && data.isBoard !== existing.isBoard) {
        await auditLog(fastify.prisma, {
          action: 'BOARD_ROLE_CHANGE',
          actorId: actor.id,
          targetId: id,
          meta: { isBoard: data.isBoard },
        })
      }
      if (data.tier !== undefined && data.tier !== existing.tier) {
        await auditUserTierChange(fastify.prisma, {
          actorId: actor.id,
          targetId: id,
          from: existing.tier,
          to: data.tier,
          reason: 'admin_patch',
        })
      }

      // Board members are always members — a board seat implies the €40/year
      // yhdistys membership, never the other way around.
      if (data.isBoard === true && !existing.isMember) {
        data.isMember = true
      }
      const memberSince = data.isMember && !existing.memberSince ? { memberSince: new Date() } : {}

      await fastify.prisma.user.update({ where: { id }, data: { ...data, ...memberSince } })

      const changes: string[] = []
      const changesFi: string[] = []
      if (data.tier !== undefined && data.tier !== existing.tier) {
        changes.push(`Plan: ${TIER_LABELS[existing.tier]} → ${TIER_LABELS[data.tier]}`)
        changesFi.push(`Paketti: ${TIER_LABELS_FI[existing.tier]} → ${TIER_LABELS_FI[data.tier]}`)
      }
      if (data.isMember !== undefined && data.isMember !== existing.isMember) {
        changes.push(data.isMember ? 'Membership: started' : 'Membership: ended')
        changesFi.push(data.isMember ? 'Jäsenyys: alkoi' : 'Jäsenyys: päättyi')
      }
      if (data.isBoard !== undefined && data.isBoard !== existing.isBoard) {
        changes.push(data.isBoard ? 'Board seat: added' : 'Board seat: removed')
        changesFi.push(data.isBoard ? 'Hallituspaikka: lisätty' : 'Hallituspaikka: poistettu')
      }
      if (changes.length > 0 && id !== actor.id) {
        await notifyUserOfBoardAccountChange(fastify.prisma, id, {
          title: 'The board updated your account',
          body: changes.join('. '),
          fi: { title: 'Hallitus päivitti tilisi', body: changesFi.join('. ') },
          url: '/settings/account',
        }).catch((err: unknown) => request.log.warn({ err }, 'account change notice failed'))
      }

      const detail = await fetchUserDetail(fastify.prisma, id)
      return reply.send(detail)
    },
  )

  fastify.post(
    '/api/admin/users/:id/suspend',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        body: openApiBody(AdminUserSuspendSchema, 'AdminUserSuspend'),
        response: openApiResponses([{ status: 200, schema: AdminUserDetailSchema, name: 'Ok' }]),
      },
    },
    async (request, reply) => {
      const actor = request.sessionUser!
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id } = routeParams

      if (id === actor.id) {
        return reply.status(400).send({ error: 'Cannot suspend your own account' })
      }

      const parsed = AdminUserSuspendSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message ?? 'Invalid body',
        })
      }

      const user = await fastify.prisma.user.findUnique({
        where: { id },
        select: {
          id: true,
          email: true,
          username: true,
          displayName: true,
          suspendedAt: true,
          uiLocale: true,
        },
      })
      if (!user) return reply.status(404).send({ error: 'User not found' })

      await fastify.prisma.user.update({
        where: { id },
        data: { suspendedAt: new Date(), suspendReason: parsed.data.reason },
      })
      if (!user.suspendedAt) {
        await sendAccountSuspendedEmail({
          to: user.email,
          uiLocale: user.uiLocale,
          displayName: safeDisplayName(user.displayName, user.username),
          reason: parsed.data.reason,
        }).catch((err: unknown) => request.log.warn({ err }, 'suspension email failed'))
      }
      // Drop live cookies immediately — validateSession also rejects suspendedAt,
      // but the short session cache could otherwise keep serving for a few seconds.
      await revokeAllSessions(fastify.prisma, id)

      await auditLog(fastify.prisma, {
        action: 'USER_SUSPEND',
        actorId: actor.id,
        targetId: id,
        meta: { reason: parsed.data.reason },
      })

      const detail = await fetchUserDetail(fastify.prisma, id)
      return reply.send(detail)
    },
  )

  fastify.post(
    '/api/admin/users/:id/unsuspend',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        response: openApiResponse(AdminUserDetailSchema, 'AdminUserDetail'),
      },
    },
    async (request, reply) => {
      const actor = request.sessionUser!
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id } = routeParams

      const user = await fastify.prisma.user.findUnique({
        where: { id },
        select: {
          id: true,
          email: true,
          username: true,
          displayName: true,
          suspendedAt: true,
          uiLocale: true,
        },
      })
      if (!user) return reply.status(404).send({ error: 'User not found' })

      await fastify.prisma.user.update({
        where: { id },
        data: { suspendedAt: null, suspendReason: null },
      })
      if (user.suspendedAt) {
        await sendAccountReinstatedEmail({
          to: user.email,
          uiLocale: user.uiLocale,
          displayName: safeDisplayName(user.displayName, user.username),
          signInUrl: `${config.appUrl.replace(/\/$/, '')}/login`,
        }).catch((err: unknown) => request.log.warn({ err }, 'reinstatement email failed'))
      }

      await auditLog(fastify.prisma, {
        action: 'USER_UNSUSPEND',
        actorId: actor.id,
        targetId: id,
      })

      const detail = await fetchUserDetail(fastify.prisma, id)
      return reply.send(detail)
    },
  )

  fastify.post(
    '/api/admin/users/:id/delete-account',
    {
      preHandler: requireBoard,
      schema: {
        tags: ['admin'],
        description: 'M19: execute GDPR account deletion (anonymize PII, cancel billing)',
        response: openApiResponse(AccountDeletionResultSchema, 'AccountDeletionResult'),
      },
    },
    async (request, reply) => {
      const actor = request.sessionUser!
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id } = routeParams

      try {
        const result = await executeAccountDeletion(fastify.prisma, request.log, {
          userId: id,
          actorId: actor.id,
        })
        return reply.send({ ok: true as const, ...result })
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Deletion failed'
        const status =
          message === 'User not found'
            ? 404
            : message.includes('already deleted') ||
                message.includes('board role') ||
                message.includes('own account')
              ? 400
              : 500
        return reply.status(status).send({ error: message })
      }
    },
  )
}

export default adminUsersRoutes
