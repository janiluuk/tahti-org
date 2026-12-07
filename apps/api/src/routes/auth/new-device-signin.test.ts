// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'

vi.mock('../../lib/security-email.js', () => ({
  sendSecurityNotice: vi.fn().mockResolvedValue(undefined),
}))

const PLACES: Record<string, { country: string; city: string | null }> = {
  '203.0.113.1': { country: 'FI', city: 'Helsinki' },
  '203.0.113.2': { country: 'FI', city: 'Tampere' },
  '203.0.113.3': { country: 'SE', city: 'Stockholm' },
}

vi.mock('../../lib/geoip.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/geoip.js')>()),
  countryFromIp: (ip: string) => PLACES[ip]?.country ?? null,
  cityFromIp: (ip: string) => PLACES[ip]?.city ?? null,
}))

import { sendSecurityNotice } from '../../lib/security-email.js'
import { buildApp } from '../../server.js'
import { prisma } from '@tahti/db'
import { cleanupUsersByEmailPrefix, createTestArtist } from '../../test/helpers.js'

const PREFIX = 'new-device-signin-'

describe('Signing in from a new device is emailed', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let userId: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const user = await createTestArtist(prisma, {
      email: `${PREFIX}user@example.com`,
      username: `${PREFIX}user`,
    })
    userId = user.id
  })

  afterAll(async () => {
    await prisma.auditLog.deleteMany({ where: { actorId: userId } })
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  const login = async (deviceLabel: string, ip = '10.0.0.1') => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: ip,
      headers: { 'x-forwarded-for': ip },
      payload: { email: `${PREFIX}user@example.com`, password: 'testpassword', deviceLabel },
    })
    expect(res.statusCode).toBe(200)
    await vi.waitFor(async () =>
      expect(
        await prisma.auditLog.count({
          where: {
            action: 'USER_LOGIN',
            actorId: userId,
            meta: { path: ['deviceLabel'], equals: deviceLabel },
          },
        }),
      ).toBeGreaterThan(0),
    )
  }

  it('stays quiet for the first sign-in and a known device, emails for a new one', async () => {
    await login('Firefox on Linux')
    await login('Firefox on Linux')
    expect(sendSecurityNotice).not.toHaveBeenCalled()

    await login('Safari on iPhone')
    expect(sendSecurityNotice).toHaveBeenCalledTimes(1)
    expect(sendSecurityNotice).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: 'New sign-in to your Tahti account',
        what: expect.stringContaining('Safari on iPhone'),
      }),
      expect.anything(),
    )
  })

  it('with a known place, emails a new device only from a new city or country', async () => {
    vi.mocked(sendSecurityNotice).mockClear()
    await login('Chrome on Windows', '203.0.113.1')
    expect(sendSecurityNotice).toHaveBeenCalledTimes(0)
    const row = await prisma.auditLog.findFirst({
      where: {
        action: 'USER_LOGIN',
        actorId: userId,
        meta: { path: ['deviceLabel'], equals: 'Chrome on Windows' },
      },
      select: { meta: true },
    })
    expect(row?.meta).toMatchObject({ country: 'FI', city: 'Helsinki' })
    expect(JSON.stringify(row?.meta)).not.toContain('203.0.113')

    await login('Edge on Windows', '203.0.113.1')
    expect(sendSecurityNotice).toHaveBeenCalledTimes(0)

    await login('Firefox on Android', '203.0.113.2')
    expect(sendSecurityNotice).toHaveBeenCalledTimes(1)
    expect(sendSecurityNotice).toHaveBeenLastCalledWith(
      expect.objectContaining({ what: expect.stringContaining('in Tampere, Finland') }),
      expect.anything(),
    )

    await login('Opera on Mac', '203.0.113.3')
    expect(sendSecurityNotice).toHaveBeenCalledTimes(2)
    expect(sendSecurityNotice).toHaveBeenLastCalledWith(
      expect.objectContaining({ what: expect.stringContaining('Stockholm, Sweden') }),
      expect.anything(),
    )

    await login('Vivaldi on Linux', '10.0.0.9')
    expect(sendSecurityNotice).toHaveBeenCalledTimes(3)
  })
})
