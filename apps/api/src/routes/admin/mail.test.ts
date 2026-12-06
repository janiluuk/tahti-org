// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../server.js'
import { prisma } from '@tahti/db'
import {
  cleanupUsersByEmailPrefix,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

vi.mock('../../lib/support-imap.js', () => ({
  supportImapConfigured: () => false,
  supportImapStatus: vi.fn(),
  listSupportMail: vi.fn(),
  getSupportMail: vi.fn(),
  markSupportMailSeen: vi.fn(),
}))

const PREFIX = 'admin-mail-'

describe('GET /api/admin/mail/*', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let boardCookie: string
  let userCookie: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)

    const board = await createTestArtist(prisma, {
      email: `${PREFIX}board@example.com`,
      username: 'admin-mail-board',
    })
    await prisma.user.update({ where: { id: board.id }, data: { isBoard: true, isMember: true } })
    boardCookie = await sessionCookieFor(prisma, board.id)

    const user = await createTestArtist(prisma, {
      email: `${PREFIX}user@example.com`,
      username: 'admin-mail-user',
    })
    userCookie = await sessionCookieFor(prisma, user.id)
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('returns unconfigured status for board members', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/mail/status',
      headers: { cookie: boardCookie },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as {
      configured: boolean
      replyFrom: string
      aliases: string[]
    }
    expect(body.configured).toBe(false)
    expect(body.replyFrom).toBe('support@tahti.live')
    expect(body.aliases).toContain('hello@tahti.live')
    expect(body.aliases).toContain('hallitus@tahti.live')
  })

  it('lists an empty mailbox when IMAP is not configured', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/mail/messages',
      headers: { cookie: boardCookie },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ configured: false, messages: [], total: 0 })
  })

  it('rejects non-board users', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/mail/status',
      headers: { cookie: userCookie },
    })
    expect(res.statusCode).toBe(403)
  })
})
