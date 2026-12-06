// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { createHash } from 'node:crypto'
import type { FastifyPluginAsync } from 'fastify'
import {
  ChatTokenResponseSchema,
  ChatTokenSchema,
  SlugParamSchema,
  containsEmailAddress,
  openApiBody,
  openApiResponse,
  parseRouteParams,
  safeDisplayName,
} from '@tahti/shared'
import { resolveChatChannelRole } from '../../lib/chat-role.js'
import { signCentrifugoToken } from '../../lib/centrifugo-jwt.js'
import { verifyHcaptcha } from '../../lib/hcaptcha.js'
import { isActiveFanSubscriber } from '../../lib/fansub.js'
import { isChatCaptchaVerified, markChatCaptchaVerified } from '../../lib/chat-captcha.js'
import { countryFromIp } from '../../lib/geoip.js'
import { isAccountChatBanned } from '../../lib/chat-ban.js'

// Rate limit: 10 tokens per IP per minute
const tokenBucket = new Map<string, { count: number; reset: number }>()

function checkRateLimit(ip: string): boolean {
  const now = Date.now()
  const entry = tokenBucket.get(ip)
  if (!entry || now > entry.reset) {
    tokenBucket.set(ip, { count: 1, reset: now + 60_000 })
    return true
  }
  if (entry.count >= 10) return false
  entry.count++
  return true
}

const chatTokenRoute: FastifyPluginAsync = async (fastify) => {
  // POST /api/chat/:slug/token { handle: string }
  // Issues a Centrifugo connection JWT. handle stored in localStorage by the client.
  fastify.post(
    '/api/chat/:slug/token',
    {
      schema: {
        tags: ['chat'],
        body: openApiBody(ChatTokenSchema, 'ChatTokenBody'),
        response: openApiResponse(ChatTokenResponseSchema, 'ChatToken'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { slug } = routeParams
      const parsed = ChatTokenSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }
      const { handle, hcaptchaToken } = parsed.data

      const ip = request.ip ?? '0.0.0.0'
      if (!checkRateLimit(ip)) {
        return reply.status(429).send({ error: 'Too many requests' })
      }

      const channel = await fastify.prisma.channel.findUnique({
        where: { slug },
        select: {
          id: true,
          userId: true,
          chatSubscribersOnly: true,
          user: { select: { chatEnabled: true } },
        },
      })

      if (!channel) return reply.status(404).send({ error: 'Channel not found' })
      // Applies to the owner too: with chat switched off there is no chat
      // panel to post into, and turning it back on is one toggle away.
      if (!channel.user.chatEnabled) return reply.status(403).send({ error: 'chat_disabled' })

      const sessionUserId = request.sessionUser?.id ?? null
      const sessionProfile = sessionUserId
        ? await fastify.prisma.user.findUnique({
            where: { id: sessionUserId },
            select: { displayName: true, username: true, countryCode: true },
          })
        : null

      const cleanHandle = sessionProfile
        ? safeDisplayName(sessionProfile.displayName, sessionProfile.username).slice(0, 32)
        : handle
      if (!sessionProfile && containsEmailAddress(cleanHandle)) {
        return reply.status(400).send({ error: 'Handle cannot be an email address' })
      }

      // Fingerprint: sha256(ip + user-agent + channel) — monthly salt kept in env
      const salt = process.env.FINGERPRINT_SALT ?? 'dev-salt'
      const ua = (request.headers['user-agent'] as string | undefined) ?? ''
      const fingerprint = createHash('sha256')
        .update(`${ip}:${ua}:${channel.id}:${salt}`)
        .digest('hex')
        .slice(0, 16)

      // hCaptcha guards the anonymous join path from bot spam — a signed-in
      // session is already a stronger anti-abuse signal than a captcha, and
      // the chat UI never renders a captcha widget for this endpoint (only
      // /signup does), so requiring one unconditionally left every signed-in
      // member unable to join a channel's chat wherever HCAPTCHA_SECRET is a
      // real, non-dev value — i.e. everywhere assertProductionSecrets()
      // requires it to be, so this endpoint was broken for everyone.
      //
      // A fingerprint that already solved hCaptcha on this channel within the
      // last 24h (markChatCaptchaVerified below, also reused by the publish
      // path — see chat-captcha.ts) skips a fresh solve, so a returning
      // anonymous visitor who reloads or comes back later the same day isn't
      // re-challenged for a captcha they already passed.
      const captchaOk =
        Boolean(sessionUserId) ||
        (await isChatCaptchaVerified(channel.id, fingerprint, { failOpen: false })) ||
        (await verifyHcaptcha(hcaptchaToken))
      if (!captchaOk) {
        return reply.status(400).send({ error: 'hCaptcha verification failed' })
      }

      // Check ban before issuing token
      const ban = await fastify.prisma.chatBan.findUnique({
        where: {
          channelId_fingerprintHash: { channelId: channel.id, fingerprintHash: fingerprint },
        },
      })

      if (ban) return reply.status(403).send({ error: 'banned' })
      if (sessionUserId && (await isAccountChatBanned(fastify.prisma, channel.id, sessionUserId))) {
        return reply.status(403).send({ error: 'banned' })
      }

      const [supporter, channelRole] = await Promise.all([
        sessionUserId
          ? isActiveFanSubscriber(fastify.prisma, channel.userId, sessionUserId)
          : Promise.resolve(false),
        sessionUserId
          ? resolveChatChannelRole(fastify.prisma, channel.id, channel.userId, sessionUserId)
          : Promise.resolve(null),
      ])
      const sessionUserCountry = sessionProfile?.countryCode ?? null

      const countryCode = sessionUserCountry ?? countryFromIp(ip)

      // The owner and their moderators run the room; they are never asked to
      // subscribe to it.
      if (channel.chatSubscribersOnly && !supporter && !channelRole) {
        return reply.status(403).send({ error: 'subscribers_only' })
      }

      // sub encodes handle + fingerprint; info carries badges + country for Centrifugo;
      // meta is backend-only: the publish proxy reads the sender and their
      // badges from it, never from the message the client sends.
      const sub = `${cleanHandle}#${fingerprint}`
      // Connection JWTs can't carry a `channel` claim in Centrifugo v5 (only
      // subscription JWTs can) — the client subscribes explicitly after connect.
      const token = signCentrifugoToken(
        {
          sub,
          info: { supporter, countryCode, channelRole },
          meta: {
            ...(sessionUserId ? { userId: sessionUserId } : {}),
            channelId: channel.id,
            supporter,
            channelRole,
            countryCode,
          },
        },
        3600,
      )

      await markChatCaptchaVerified(channel.id, fingerprint)

      // LISTENER-003: cookie survives localStorage clears (non-HttpOnly so client can read it too).
      reply.setCookie('tahti_chat_handle', cleanHandle, {
        path: '/',
        maxAge: 365 * 24 * 60 * 60,
        sameSite: 'lax',
        httpOnly: false,
      })

      return reply.send({
        token,
        handle: cleanHandle,
        fingerprint,
        supporter,
        countryCode,
        channelRole,
      })
    },
  )
}

export default chatTokenRoute
