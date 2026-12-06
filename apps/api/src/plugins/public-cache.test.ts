// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import Fastify from 'fastify'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../server.js'
import publicCache, { PUBLIC_CACHE_CONTROL, PUBLIC_CACHEABLE_GET_ROUTES } from './public-cache.js'

vi.mock('../lib/minio.js', () => ({
  s3: { send: vi.fn().mockResolvedValue({}) },
}))

async function probeApp() {
  const app = Fastify()
  app.decorateRequest('sessionUser', null)
  app.addHook('preHandler', async (request) => {
    if (request.headers['x-test-user']) {
      request.sessionUser = { id: 'u1' } as never
    }
  })
  await app.register(publicCache)
  app.get('/api/top-lists', async () => ({ ok: true }))
  app.get('/api/me/profile', async () => ({ ok: true }))
  app.get('/api/admin/top-lists', async () => ({ ok: true }))
  app.get('/api/releases/latest', async (_request, reply) =>
    reply.header('Cache-Control', 'no-store').send({ ok: true }),
  )
  app.get('/api/discover/latest-tracks', async (_request, reply) =>
    reply.status(400).send({ error: 'bad' }),
  )
  app.get('/api/v1/addons/homepage', async (_request, reply) =>
    reply.header('Set-Cookie', 'a=b').send({ ok: true }),
  )
  app.post('/api/top-lists', async () => ({ ok: true }))
  await app.ready()
  return app
}

describe('public GET cache headers', () => {
  it('caches an anonymous public route and varies on credentials', async () => {
    const app = await probeApp()
    try {
      const res = await app.inject({ method: 'GET', url: '/api/top-lists' })
      expect(res.headers['cache-control']).toBe(PUBLIC_CACHE_CONTROL)
      expect(res.headers.vary).toBe('Cookie, Authorization')
      expect(res.headers.etag).toMatch(/^W\//)
    } finally {
      await app.close()
    }
  })

  it('answers 304 when If-None-Match matches the weak ETag', async () => {
    const app = await probeApp()
    try {
      const first = await app.inject({ method: 'GET', url: '/api/top-lists' })
      const etag = first.headers.etag
      expect(etag).toBeTruthy()
      const again = await app.inject({
        method: 'GET',
        url: '/api/top-lists',
        headers: { 'if-none-match': String(etag) },
      })
      expect(again.statusCode).toBe(304)
      expect(again.body).toBe('')
    } finally {
      await app.close()
    }
  })

  it('does not cache when the request is authenticated', async () => {
    const app = await probeApp()
    try {
      const session = await app.inject({
        method: 'GET',
        url: '/api/top-lists',
        headers: { 'x-test-user': '1' },
      })
      expect(session.headers['cache-control']).toBeUndefined()

      const bearer = await app.inject({
        method: 'GET',
        url: '/api/top-lists',
        headers: { authorization: 'Bearer abc' },
      })
      expect(bearer.headers['cache-control']).toBeUndefined()
    } finally {
      await app.close()
    }
  })

  it('leaves /api/me, admin, non-GET, errors, cookies and route-set headers alone', async () => {
    const app = await probeApp()
    try {
      for (const url of ['/api/me/profile', '/api/admin/top-lists']) {
        const res = await app.inject({ method: 'GET', url })
        expect(res.headers['cache-control']).toBeUndefined()
      }
      const post = await app.inject({ method: 'POST', url: '/api/top-lists' })
      expect(post.headers['cache-control']).toBeUndefined()

      const error = await app.inject({ method: 'GET', url: '/api/discover/latest-tracks' })
      expect(error.headers['cache-control']).toBeUndefined()

      const cookie = await app.inject({ method: 'GET', url: '/api/v1/addons/homepage' })
      expect(cookie.headers['cache-control']).toBeUndefined()

      const own = await app.inject({ method: 'GET', url: '/api/releases/latest' })
      expect(own.headers['cache-control']).toBe('no-store')
    } finally {
      await app.close()
    }
  })
})

describe('public cache allowlist against the real app', () => {
  let app: Awaited<ReturnType<typeof buildApp>>

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
  })

  afterAll(async () => app.close())

  it('only lists GET routes that exist and never /api/me or admin', () => {
    for (const route of PUBLIC_CACHEABLE_GET_ROUTES) {
      expect(app.hasRoute({ method: 'GET', url: route })).toBe(true)
      expect(route).not.toMatch(/^\/api\/(me|admin|internal)\b/)
    }
  })

  it('does not publicly cache an authenticated route', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/me/profile' })
    expect(res.statusCode).toBe(401)
    expect(res.headers['cache-control'] ?? '').not.toContain('public')
  })

  it('sets a weak ETag on an anonymous public-cacheable GET', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/releases/latest' })
    expect(res.statusCode).toBe(200)
    expect(res.headers['cache-control']).toBe(PUBLIC_CACHE_CONTROL)
    expect(res.headers.etag).toMatch(/^W\//)
  })
})
