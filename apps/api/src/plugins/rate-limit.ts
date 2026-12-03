// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

// Redis token-bucket rate limiting for Fastify.
// Applied globally — individual routes can override limits via config.
// Per-IP buckets: RATE_LIMIT_API_MAX for API routes, RATE_LIMIT_AUTH_MAX for auth
// routes (counted separately) — see docs/technical/rate-limit-policy.md.

import fp from 'fastify-plugin'
import type { FastifyPluginAsync, FastifyRequest, FastifyReply } from 'fastify'
import { config } from '../config.js'
import { getOptionalRedisClient, noteRedisFailure } from '../lib/redis.js'
import { rateLimitWhenRedisUnavailable } from '../lib/rate-limit-fallback.js'
import {
  usesAuthRateLimit,
  editorRateLimitTier,
  isBulkImportRoute,
  isReleaseMutationRoute,
} from '../lib/rate-limit-routes.js'

interface RateLimitConfig {
  max: number
  windowSec: number
  keyPrefix?: string
}

export function defaultLimit(): RateLimitConfig {
  return { max: config.rateLimit.apiMaxPerMin, windowSec: 60 }
}

// Own bucket: sharing `rl:api:<ip>` meant ordinary page traffic counted
// against the much lower login limit, so a busy session locked sign-in.
export function authLimit(): RateLimitConfig {
  return { max: config.rateLimit.authMaxPerMin, windowSec: 60, keyPrefix: 'auth' }
}

export function rateLimitKey(limit: RateLimitConfig, ip: string, nowMs = Date.now()): string {
  return `rl:${limit.keyPrefix ?? 'api'}:${ip}:${Math.floor(nowMs / (limit.windowSec * 1000))}`
}

async function checkLimit(
  ip: string,
  route: string,
  limit: RateLimitConfig,
): Promise<{ ok: boolean; remaining: number; resetSec: number }> {
  const rd = await getOptionalRedisClient()
  if (!rd) {
    return rateLimitWhenRedisUnavailable(config.rateLimit.redisFailOpen, limit.windowSec)
  }
  const key = rateLimitKey(limit, ip)

  try {
    const count = await rd.incr(key)
    if (count === 1) await rd.expire(key, limit.windowSec)

    const ttl = await rd.ttl(key)
    const ok = count <= limit.max
    return { ok, remaining: Math.max(0, limit.max - count), resetSec: ttl }
  } catch (err) {
    noteRedisFailure(err)
    throw err
  }
}

const rateLimitPlugin: FastifyPluginAsync = async (fastify) => {
  fastify.addHook('preHandler', async (request: FastifyRequest, reply: FastifyReply) => {
    // Disabled in test mode
    if (process.env.NODE_ENV === 'test') return

    // Skip internal routes
    if (
      request.url.startsWith('/internal/') ||
      request.url === '/health' ||
      request.url === '/metrics' ||
      request.url === '/api/v1/status' ||
      request.url === '/source'
    ) {
      return
    }

    const ip = request.ip ?? '0.0.0.0'

    if (
      (request.url.startsWith('/api/support/contact') ||
        request.url.startsWith('/api/beta/apply')) &&
      request.method === 'POST'
    ) {
      const limit = { max: 3, windowSec: 3600, keyPrefix: 'support' }
      const { ok, remaining, resetSec } = await checkLimit(ip, request.url, limit).catch(() =>
        rateLimitWhenRedisUnavailable(config.rateLimit.redisFailOpen, limit.windowSec),
      )
      reply.header('X-RateLimit-Remaining', remaining)
      reply.header('X-RateLimit-Reset', resetSec)
      if (!ok) {
        return reply
          .status(429)
          .send({ error: 'Too many support requests', retryAfterSec: resetSec })
      }
      return
    }

    if (request.url.startsWith('/api/v1/embeds/thumbnail') && request.method === 'GET') {
      const limit = { max: 120, windowSec: 60, keyPrefix: 'embed-thumbnail' }
      const { ok, remaining, resetSec } = await checkLimit(ip, request.url, limit).catch(() =>
        rateLimitWhenRedisUnavailable(config.rateLimit.redisFailOpen, limit.windowSec),
      )
      reply.header('X-RateLimit-Remaining', remaining)
      reply.header('X-RateLimit-Reset', resetSec)
      if (!ok) {
        return reply
          .status(429)
          .send({ error: 'Too many thumbnail lookups', retryAfterSec: resetSec })
      }
      return
    }

    if (request.url === '/api/newsletter/subscribe' && request.method === 'POST') {
      const limit = { max: 1, windowSec: 86400, keyPrefix: 'newsletter-subscribe' }
      const { ok, remaining, resetSec } = await checkLimit(ip, request.url, limit).catch(() =>
        rateLimitWhenRedisUnavailable(config.rateLimit.redisFailOpen, limit.windowSec),
      )
      reply.header('X-RateLimit-Remaining', remaining)
      reply.header('X-RateLimit-Reset', resetSec)
      if (!ok) {
        return reply.status(429).send({
          error: 'Too many subscription requests from this address today',
          retryAfterSec: resetSec,
        })
      }
      return
    }

    if (request.url.startsWith('/api/v1/reports') && request.method === 'POST') {
      const limit = { max: 5, windowSec: 3600, keyPrefix: 'content-report' }
      const { ok, remaining, resetSec } = await checkLimit(ip, request.url, limit).catch(() =>
        rateLimitWhenRedisUnavailable(config.rateLimit.redisFailOpen, limit.windowSec),
      )
      reply.header('X-RateLimit-Remaining', remaining)
      reply.header('X-RateLimit-Reset', resetSec)
      if (!ok) {
        return reply.status(429).send({ error: 'Too many reports', retryAfterSec: resetSec })
      }
      return
    }

    if (
      /^\/api\/v1\/governance\/motions\/[^/]+\/comments$/.test(request.url) &&
      request.method === 'POST'
    ) {
      const limit = { max: 30, windowSec: 3600, keyPrefix: 'motion-comment' }
      const { ok, remaining, resetSec } = await checkLimit(ip, request.url, limit).catch(() =>
        rateLimitWhenRedisUnavailable(config.rateLimit.redisFailOpen, limit.windowSec),
      )
      reply.header('X-RateLimit-Remaining', remaining)
      reply.header('X-RateLimit-Reset', resetSec)
      if (!ok) {
        return reply.status(429).send({ error: 'Too many comments', retryAfterSec: resetSec })
      }
      return
    }

    if (/^\/api\/v1\/collections\/[^/]+\/items$/.test(request.url) && request.method === 'POST') {
      const limit = { max: 20, windowSec: 3600, keyPrefix: 'collab-add-track' }
      const { ok, remaining, resetSec } = await checkLimit(ip, request.url, limit).catch(() =>
        rateLimitWhenRedisUnavailable(config.rateLimit.redisFailOpen, limit.windowSec),
      )
      reply.header('X-RateLimit-Remaining', remaining)
      reply.header('X-RateLimit-Reset', resetSec)
      if (!ok) {
        return reply.status(429).send({ error: 'Too many tracks added', retryAfterSec: resetSec })
      }
      return
    }

    if (isBulkImportRoute(request.url, request.method)) {
      const limit = { max: 5, windowSec: 3600, keyPrefix: 'bulk-import' }
      const { ok, remaining, resetSec } = await checkLimit(ip, request.url, limit).catch(() =>
        rateLimitWhenRedisUnavailable(config.rateLimit.redisFailOpen, limit.windowSec),
      )
      reply.header('X-RateLimit-Remaining', remaining)
      reply.header('X-RateLimit-Reset', resetSec)
      if (!ok) {
        return reply.status(429).send({
          error: 'Too many bulk import requests',
          retryAfterSec: resetSec,
        })
      }
      return
    }

    if (isReleaseMutationRoute(request.url, request.method)) {
      const limit = {
        max: config.rateLimit.releaseMutationMaxPerMin,
        windowSec: 60,
        keyPrefix: 'release-mut',
      }
      const { ok, remaining, resetSec } = await checkLimit(ip, request.url, limit).catch(() =>
        rateLimitWhenRedisUnavailable(config.rateLimit.redisFailOpen, limit.windowSec),
      )
      reply.header('X-RateLimit-Remaining', remaining)
      reply.header('X-RateLimit-Reset', resetSec)
      if (!ok) {
        return reply.status(429).send({
          error: 'Too many release edits',
          retryAfterSec: resetSec,
        })
      }
      return
    }

    const editorTier = editorRateLimitTier(request.url, request.method)
    if (editorTier === 'heavy') {
      const limit = { max: 10, windowSec: 3600, keyPrefix: 'editor-heavy' }
      const { ok, remaining, resetSec } = await checkLimit(ip, request.url, limit).catch(() =>
        rateLimitWhenRedisUnavailable(config.rateLimit.redisFailOpen, limit.windowSec),
      )
      reply.header('X-RateLimit-Remaining', remaining)
      reply.header('X-RateLimit-Reset', resetSec)
      if (!ok) {
        return reply.status(429).send({
          error: 'Too many editor render requests',
          retryAfterSec: resetSec,
        })
      }
      return
    }
    if (editorTier === 'draft') {
      const limit = { max: 60, windowSec: 60, keyPrefix: 'editor-draft' }
      const { ok, remaining, resetSec } = await checkLimit(ip, request.url, limit).catch(() =>
        rateLimitWhenRedisUnavailable(config.rateLimit.redisFailOpen, limit.windowSec),
      )
      reply.header('X-RateLimit-Remaining', remaining)
      reply.header('X-RateLimit-Reset', resetSec)
      if (!ok) {
        return reply.status(429).send({
          error: 'Too many editor autosave requests',
          retryAfterSec: resetSec,
        })
      }
      return
    }

    const isAuthRoute = usesAuthRateLimit(request.url, request.method)
    const limit = isAuthRoute ? authLimit() : defaultLimit()

    const { ok, remaining, resetSec } = await checkLimit(ip, request.url, limit).catch(() =>
      rateLimitWhenRedisUnavailable(config.rateLimit.redisFailOpen, limit.windowSec),
    )

    reply.header('X-RateLimit-Remaining', remaining)
    reply.header('X-RateLimit-Reset', resetSec)

    if (!ok) {
      return reply.status(429).send({ error: 'Too many requests', retryAfterSec: resetSec })
    }
  })
}

export default fp(rateLimitPlugin, { name: 'rate-limit' })
