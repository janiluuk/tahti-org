// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { prisma } from '@tahti/db'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { config } from '../../config.js'
import { csrfTokenFor } from '../../lib/csrf.js'
import { buildApp } from '../../server.js'
import { createTestArtist } from '../../test/helpers.js'

const PREFIX = 'csrf-test-'

describe('CSRF protection on the real API', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  const original = config.csrfProtection

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
    await createTestArtist(prisma, { email: `${PREFIX}a@example.com`, username: `${PREFIX}a` })
  })

  afterEach(() => {
    config.csrfProtection = original
  })

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
    await app.close()
  })

  async function login() {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: `${PREFIX}a@example.com`, password: 'testpassword' },
    })
    expect(response.statusCode).toBe(200)
    const session = response.cookies.find((c) => c.name === 'tahti_session')!.value
    return { response, session }
  }

  it('changes nothing while off: no token, and a write without one works', async () => {
    const { response, session } = await login()
    expect(response.cookies.some((c) => c.name === 'tahti_csrf')).toBe(false)
    expect(response.headers['x-csrf-token']).toBeUndefined()

    const logout = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      cookies: { tahti_session: session },
    })
    expect(logout.statusCode).toBe(200)
  })

  it('login hands out the session-bound token; enforce needs it on writes', async () => {
    config.csrfProtection = 'enforce'
    const { response, session } = await login()
    const token = csrfTokenFor(session)
    expect(response.cookies.find((c) => c.name === 'tahti_csrf')?.value).toBe(token)
    expect(response.headers['x-csrf-token']).toBe(token)

    const me = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      cookies: { tahti_session: session },
    })
    expect(me.statusCode).toBe(200)
    expect(me.headers['x-csrf-token']).toBe(token)

    const forged = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      cookies: { tahti_session: session, tahti_csrf: token },
    })
    expect(forged.statusCode).toBe(403)

    const logout = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      cookies: { tahti_session: session, tahti_csrf: token },
      headers: { 'x-csrf-token': token },
    })
    expect(logout.statusCode).toBe(200)
    const cleared = logout.cookies.find((c) => c.name === 'tahti_csrf')
    expect(cleared?.value).toBe('')
  })

  it('report mode only logs a write without the token', async () => {
    config.csrfProtection = 'report'
    const { session } = await login()
    const logout = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      cookies: { tahti_session: session },
    })
    expect(logout.statusCode).toBe(200)
  })
})
