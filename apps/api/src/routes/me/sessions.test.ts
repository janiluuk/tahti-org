// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import { createSession } from '../../lib/session.js'
import { hashPassword } from '../../lib/password.js'

const TEST_EMAIL_PREFIX = 'session-ip-test-'
const PUBLIC_IP = '203.0.113.44'

describe('GET /api/me/sessions IP and country', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let userId: string
  let email: string
  let username: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()

    await prisma.user.deleteMany({ where: { email: { startsWith: TEST_EMAIL_PREFIX } } })

    const stamp = Date.now().toString(36)
    email = `${TEST_EMAIL_PREFIX}${stamp}@example.com`
    username = `sip-${stamp}`
    const user = await prisma.user.create({
      data: {
        email,
        username,
        displayName: 'Session IP',
        passwordHash: await hashPassword('correctpassword'),
        emailVerifiedAt: new Date(),
        membership: { create: { status: 'ACTIVE', activatedAt: new Date() } },
      },
    })
    userId = user.id
  })

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { startsWith: TEST_EMAIL_PREFIX } } })
    await app.close()
  })

  it('stores IP on login and returns it on the devices list', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-forwarded-for': PUBLIC_IP },
      payload: { email, password: 'correctpassword', deviceLabel: 'Test browser' },
    })
    expect(login.statusCode).toBe(200)
    const cookie = login.cookies.find((c) => c.name === 'tahti_session')
    expect(cookie?.value).toBeTruthy()

    const stored = await prisma.session.findUnique({ where: { id: cookie!.value } })
    expect(stored?.ipAddress).toBe(PUBLIC_IP)

    const list = await app.inject({
      method: 'GET',
      url: '/api/me/sessions',
      cookies: { tahti_session: cookie!.value },
    })
    expect(list.statusCode).toBe(200)
    const current = list.json().sessions.find((s: { current: boolean }) => s.current)
    expect(current?.ipAddress).toBe(PUBLIC_IP)
    expect(current?.deviceLabel).toBe('Test browser')
  })

  it('falls back to the request IP for an older current session without one', async () => {
    const session = await createSession(prisma, userId, { deviceLabel: 'Legacy' })
    const list = await app.inject({
      method: 'GET',
      url: '/api/me/sessions',
      headers: { 'x-forwarded-for': '198.51.100.9' },
      cookies: { tahti_session: session.id },
    })
    expect(list.statusCode).toBe(200)
    const current = list.json().sessions.find((s: { id: string }) => s.id === session.id)
    expect(current?.current).toBe(true)
    expect(current?.ipAddress).toBe('198.51.100.9')
  })
})
