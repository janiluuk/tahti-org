// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import cookie from '@fastify/cookie'
import Fastify from 'fastify'
import fp from 'fastify-plugin'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config, type CsrfMode } from '../config.js'
import { csrfTokenFor } from '../lib/csrf.js'
import csrf from './csrf.js'

/** Stands in for the auth plugin: `tahti_session=<id>` signs in by cookie,
 * `Authorization: Bearer <id>` by access token. */
const fakeAuth = fp(
  async (fastify) => {
    fastify.decorateRequest('authSessionId', null)
    fastify.decorateRequest('authViaCookie', false)
    fastify.addHook('preHandler', async (request) => {
      const bearer = request.headers.authorization?.replace('Bearer ', '')
      if (bearer) {
        request.authSessionId = bearer
        return
      }
      const id = request.cookies.tahti_session
      if (id) {
        request.authSessionId = id
        request.authViaCookie = true
      }
    })
  },
  { name: 'auth' },
)

async function buildTestApp() {
  const app = Fastify()
  await app.register(cookie)
  await app.register(fakeAuth)
  await app.register(csrf)
  app.get('/api/me', async () => ({ ok: true }))
  app.post('/api/me/thing', async () => ({ ok: true }))
  return app
}

describe('CSRF plugin', () => {
  const original = config.csrfProtection
  let app: Awaited<ReturnType<typeof buildTestApp>>
  const setMode = (mode: CsrfMode) => {
    config.csrfProtection = mode
  }

  beforeEach(async () => {
    app = await buildTestApp()
  })

  afterEach(async () => {
    config.csrfProtection = original
    await app.close()
    vi.restoreAllMocks()
  })

  it('is off by default: no cookie, no header, no check', async () => {
    expect(original).toBe('off')
    const get = await app.inject({
      method: 'GET',
      url: '/api/me',
      cookies: { tahti_session: 's1' },
    })
    expect(get.headers['x-csrf-token']).toBeUndefined()
    expect(get.cookies.find((c) => c.name === 'tahti_csrf')).toBeUndefined()

    const post = await app.inject({
      method: 'POST',
      url: '/api/me/thing',
      cookies: { tahti_session: 's1' },
    })
    expect(post.statusCode).toBe(200)
  })

  it('issues the session-bound token as a readable cookie and a header', async () => {
    setMode('report')
    const res = await app.inject({
      method: 'GET',
      url: '/api/me',
      cookies: { tahti_session: 's1' },
    })
    const token = csrfTokenFor('s1')
    expect(res.headers['x-csrf-token']).toBe(token)
    const issued = res.cookies.find((c) => c.name === 'tahti_csrf')
    expect(issued?.value).toBe(token)
    expect(issued?.httpOnly).toBeFalsy()
    expect(csrfTokenFor('s2')).not.toBe(token)
  })

  it('does not re-set a cookie that already holds the right token', async () => {
    setMode('report')
    const res = await app.inject({
      method: 'GET',
      url: '/api/me',
      cookies: { tahti_session: 's1', tahti_csrf: csrfTokenFor('s1') },
    })
    expect(res.cookies.find((c) => c.name === 'tahti_csrf')).toBeUndefined()
    expect(res.headers['x-csrf-token']).toBe(csrfTokenFor('s1'))
  })

  it('report mode logs a missing token but lets the request through', async () => {
    setMode('report')
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/thing',
      cookies: { tahti_session: 's1' },
    })
    expect(res.statusCode).toBe(200)
  })

  it('enforce mode rejects a cookie-session write without the token', async () => {
    setMode('enforce')
    for (const headers of [
      {},
      { 'x-csrf-token': 'forged' },
      { 'x-csrf-token': csrfTokenFor('s2') },
    ]) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/me/thing',
        cookies: { tahti_session: 's1', tahti_csrf: 'forged' },
        headers,
      })
      expect(res.statusCode).toBe(403)
      expect(res.json()).toMatchObject({ code: 'csrf_failed' })
    }
  })

  it('enforce mode accepts the matching token, reads, bearer auth and signed-out writes', async () => {
    setMode('enforce')
    const withToken = await app.inject({
      method: 'POST',
      url: '/api/me/thing',
      cookies: { tahti_session: 's1' },
      headers: { 'x-csrf-token': csrfTokenFor('s1') },
    })
    expect(withToken.statusCode).toBe(200)

    const read = await app.inject({
      method: 'GET',
      url: '/api/me',
      cookies: { tahti_session: 's1' },
    })
    expect(read.statusCode).toBe(200)

    const bearer = await app.inject({
      method: 'POST',
      url: '/api/me/thing',
      headers: { authorization: 'Bearer s1' },
    })
    expect(bearer.statusCode).toBe(200)

    const signedOut = await app.inject({ method: 'POST', url: '/api/me/thing' })
    expect(signedOut.statusCode).toBe(200)
  })
})
