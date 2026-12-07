// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { buildApp } from '../../server.js'
import { prisma } from '@tahti/db'
import {
  cleanupUsersByEmailPrefix,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const PREFIX = 'support-contact-form-'

describe('POST /api/support/contact', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let artistId: string
  let artistCookie: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: 'sup-contact-artist',
    })
    artistId = artist.id
    artistCookie = await sessionCookieFor(prisma, artist.id)
  })

  afterAll(async () => {
    await prisma.supportTicket.deleteMany({ where: { subject: { startsWith: PREFIX } } })
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  const post = (payload: Record<string, unknown>, cookie?: string) =>
    app.inject({
      method: 'POST',
      url: '/api/support/contact',
      headers: cookie ? { cookie } : {},
      payload,
    })

  it('asks a signed-out visitor for a reply address', async () => {
    const res = await post({ subject: `${PREFIX}no email`, message: 'Hello' })
    expect(res.statusCode).toBe(400)
    expect(res.json()).toEqual({ error: 'contactEmail is required when not signed in' })
  })

  it('stores feedback from a signed-out visitor with their address and OTHER category', async () => {
    const subject = `${PREFIX}feedback`
    const res = await post({
      subject,
      message: 'The help pages are great.',
      contactEmail: 'visitor@example.com',
    })
    expect(res.statusCode).toBe(201)
    const { ticketId } = res.json() as { ok: true; ticketId: string }
    const ticket = await prisma.supportTicket.findUniqueOrThrow({ where: { id: BigInt(ticketId) } })
    expect(ticket.artistId).toBeNull()
    expect(ticket.contactEmail).toBe('visitor@example.com')
    expect(ticket.category).toBe('OTHER')
  })

  it('links a signed-in request to the account and drops any typed address', async () => {
    const subject = `${PREFIX}signed in`
    const res = await post(
      {
        subject,
        message: 'Upload stalls.',
        category: 'TECHNICAL',
        contactEmail: 'other@example.com',
      },
      artistCookie,
    )
    expect(res.statusCode).toBe(201)
    const ticket = await prisma.supportTicket.findFirstOrThrow({ where: { subject } })
    expect(ticket.artistId).toBe(artistId)
    expect(ticket.contactEmail).toBeNull()
    expect(ticket.category).toBe('TECHNICAL')
  })

  it('rejects an unknown category and a blank subject', async () => {
    const badCategory = await post(
      { subject: `${PREFIX}bad`, message: 'x', category: 'FEEDBACK' },
      artistCookie,
    )
    expect(badCategory.statusCode).toBe(400)
    const blank = await post({ subject: '   ', message: 'x' }, artistCookie)
    expect(blank.statusCode).toBe(400)
  })

  it('rejects a malformed reply address', async () => {
    const res = await post({ subject: `${PREFIX}bad mail`, message: 'x', contactEmail: 'nope' })
    expect(res.statusCode).toBe(400)
  })
})
