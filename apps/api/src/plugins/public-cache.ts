// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { createHash } from 'node:crypto'
import fp from 'fastify-plugin'
import type { FastifyPluginAsync } from 'fastify'

export const PUBLIC_CACHE_CONTROL = 'public, max-age=30, stale-while-revalidate=300'

/**
 * Anonymous Listen / Discover reads. Matched against the route pattern, so only
 * routes named here are ever cacheable; everything else keeps its own headers.
 * Add a route only if its anonymous body is the same for every visitor and
 * tolerates ~30 s of staleness (no per-IP data, no live state that must be fresh).
 */
export const PUBLIC_CACHEABLE_GET_ROUTES: ReadonlySet<string> = new Set([
  '/api/discover/latest-tracks',
  '/api/v1/tahti-selects/gallery',
  '/api/top-lists',
  '/api/top-lists/loved',
  '/api/releases/latest',
  '/api/v1/internet-radio/presets/enabled',
  '/api/v1/addons/homepage',
  '/api/v1/channels',
  '/api/v1/channels/directory',
  '/api/channels/:slug',
  '/api/channels/:slug/items',
  '/api/channels/:slug/posts',
  '/api/channels/:slug/embeds',
  '/api/channels/:slug/schedule',
  '/api/v1/u/:username/profile',
  '/api/tracks/:id',
])

function mergeVary(existing: unknown, add: string[]): string {
  const current = (Array.isArray(existing) ? existing.join(',') : String(existing ?? ''))
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
  const seen = new Set(current.map((part) => part.toLowerCase()))
  for (const name of add) if (!seen.has(name.toLowerCase())) current.push(name)
  return current.join(', ')
}

function weakEtag(payload: unknown): string | null {
  if (typeof payload === 'string') {
    return `W/"${createHash('sha1').update(payload).digest('base64url')}"`
  }
  if (Buffer.isBuffer(payload)) {
    return `W/"${createHash('sha1').update(payload).digest('base64url')}"`
  }
  return null
}

/**
 * Short shared-cache lifetime for allowlisted anonymous GETs. Skipped when the
 * request carries credentials (session user or Authorization header), the
 * response is not a plain 200, sets a cookie, or the route already chose its own
 * Cache-Control. `Vary: Cookie, Authorization` keeps signed-in variants apart.
 * Weak ETag + If-None-Match → 304 when the body is a string/Buffer.
 */
const publicCachePlugin: FastifyPluginAsync = async (fastify) => {
  fastify.addHook('onSend', async (request, reply, payload) => {
    if (request.method !== 'GET') return payload
    if (reply.statusCode !== 200) return payload
    const route = request.routeOptions?.url
    if (!route || !PUBLIC_CACHEABLE_GET_ROUTES.has(route)) return payload
    if (request.sessionUser || request.headers.authorization) return payload
    if (reply.hasHeader('set-cookie') || reply.hasHeader('cache-control')) return payload

    reply.header('Cache-Control', PUBLIC_CACHE_CONTROL)
    reply.header('Vary', mergeVary(reply.getHeader('vary'), ['Cookie', 'Authorization']))

    const etag = weakEtag(payload)
    if (etag) {
      reply.header('ETag', etag)
      const inm = request.headers['if-none-match']
      if (typeof inm === 'string' && inm.split(',').some((part) => part.trim() === etag)) {
        reply.code(304)
        return null
      }
    }

    return payload
  })
}

export default fp(publicCachePlugin, { name: 'public-cache' })
