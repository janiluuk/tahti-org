// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import {
  AuthRegisterResponseSchema,
  RegisterSchema,
  RESERVED_CHANNEL_SLUGS,
  openApiBody,
  openApiResponses,
} from '@tahti/shared'
import { hashPassword } from '../../lib/password.js'
import { generateVerificationToken, verificationExpiresAt } from '../../lib/token.js'
import { sendVerificationEmail } from '../../lib/email.js'
import { verifyHcaptcha } from '../../lib/hcaptcha.js'
import { auditLog } from '../../lib/audit.js'
import { nanoid } from 'nanoid'

const RESERVED = new Set<string>(RESERVED_CHANNEL_SLUGS)

const registerRoute: FastifyPluginAsync = async (fastify) => {
  fastify.post(
    '/api/auth/register',
    {
      schema: {
        tags: ['auth'],
        body: openApiBody(RegisterSchema, 'Register'),
        response: openApiResponses([
          { status: 201, schema: AuthRegisterResponseSchema, name: 'AuthRegister' },
        ]),
      },
    },
    async (request, reply) => {
      const parsed = RegisterSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({
          error: 'Validation error',
          issues: parsed.error.issues.map((i) => ({ path: i.path, message: i.message })),
        })
      }

      const { email, password, username, displayName, gender, countryCode, hcaptchaToken } =
        parsed.data
      if (!(await verifyHcaptcha(hcaptchaToken))) {
        return reply.status(400).send({ error: 'hCaptcha verification failed' })
      }

      if (RESERVED.has(username)) {
        return reply.status(409).send({ error: 'username is reserved' })
      }

      // Check uniqueness
      const existing = await fastify.prisma.user.findFirst({
        where: { OR: [{ email }, { username }] },
        select: { email: true, username: true },
      })

      if (existing) {
        const field = existing.email === email ? 'email' : 'username'
        return reply.status(409).send({ error: `${field} is already taken` })
      }

      const passwordHash = await hashPassword(password)

      // Derive channel slug from username (same value for now)
      const channelSlug = username
      // Generate live source credentials (rotatable later from dashboard)
      const liveSourceMount = `/live/${channelSlug}`
      const liveSourcePass = nanoid(24)
      const rtmpStreamKey = `${channelSlug}__${nanoid(32)}`
      const liveSourcePassHash = await hashPassword(liveSourcePass)
      const rtmpStreamKeyHash = await hashPassword(rtmpStreamKey)

      const user = await fastify.prisma.$transaction(async (tx) => {
        const u = await tx.user.create({
          data: {
            email,
            passwordHash,
            username,
            displayName,
            gender: gender || null,
            countryCode: countryCode || null,
            membership: { create: {} },
            channel: {
              create: {
                slug: channelSlug,
                liveSourceMount,
                liveSourcePass,
                liveSourcePassHash,
                rtmpStreamKey,
                rtmpStreamKeyHash,
              },
            },
          },
          select: { id: true, email: true, displayName: true },
        })

        const token = generateVerificationToken()
        await tx.emailVerification.create({
          data: {
            userId: u.id,
            token,
            expiresAt: verificationExpiresAt(),
          },
        })

        return { ...u, verificationToken: token }
      })

      // Fire-and-forget email (log errors but don't fail the request)
      sendVerificationEmail(user.email, user.displayName, user.verificationToken).catch(
        (err: unknown) => fastify.log.error({ err }, 'Failed to send verification email'),
      )

      void auditLog(fastify.prisma, {
        action: 'USER_REGISTER',
        actorId: user.id,
        meta: { username, email },
      })

      return reply.status(201).send({
        message: 'Registration successful — check your email to verify your address',
        userId: user.id,
      })
    },
  )
}

export default registerRoute
