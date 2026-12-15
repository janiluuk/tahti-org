// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '../../config.js'
import { decryptStreamKey } from '../../lib/stream-key-enc.js'
import { withArtistApi } from '../../test/test-context.js'

const saved = { personal: { ...config.email.personal }, host: config.email.imap.host }

function enableMail() {
  config.email.personal.provisionUrl = 'http://provisioner.test'
  config.email.personal.provisionToken = 'token-1'
  config.email.imap.host = 'imap.test'
}

describe('/api/me/mail', () => {
  beforeEach(() => {
    Object.assign(config.email.personal, saved.personal)
    config.email.imap.host = ''
  })
  afterEach(() => {
    Object.assign(config.email.personal, saved.personal)
    config.email.imap.host = saved.host
    vi.restoreAllMocks()
  })

  it('says the address an artist would get, and that mail is not set up', async () => {
    await withArtistApi(
      { prefix: 'pmail-off-', username: 'pmail-off' },
      async ({ app, cookie }) => {
        const res = await app.inject({ method: 'GET', url: '/api/me/mail', headers: { cookie } })
        expect(res.json()).toMatchObject({
          available: false,
          eligible: true,
          blocked: 'unavailable',
          address: 'pmail-off@tahti.live',
          active: false,
        })
        const activate = await app.inject({
          method: 'POST',
          url: '/api/me/mail/activate',
          headers: { cookie },
        })
        expect(activate.statusCode).toBe(503)
      },
    )
  })

  it('creates the mailbox through the provisioner and keeps its password encrypted', async () => {
    enableMail()
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}', { status: 201 }))
    await withArtistApi(
      { prefix: 'pmail-on-', username: 'pmail-on' },
      async ({ app, cookie, prisma, artist }) => {
        const res = await app.inject({
          method: 'POST',
          url: '/api/me/mail/activate',
          headers: { cookie },
        })
        expect(res.statusCode).toBe(200)
        expect(res.json()).toMatchObject({ active: true, address: 'pmail-on@tahti.live' })
        const [url, init] = fetchSpy.mock.calls[0]!
        expect(url).toBe('http://provisioner.test/mailboxes')
        expect((init!.headers as Record<string, string>).authorization).toBe('Bearer token-1')
        const sent = JSON.parse(String(init!.body)) as { address: string; password: string }
        expect(sent.address).toBe('pmail-on@tahti.live')
        const row = await prisma.user.findUniqueOrThrow({ where: { id: artist.id } })
        expect(row.personalMailAt).not.toBeNull()
        expect(row.personalMailPassEnc).not.toContain(sent.password)
        expect(decryptStreamKey(row.personalMailPassEnc!)).toBe(sent.password)

        const again = await app.inject({
          method: 'POST',
          url: '/api/me/mail/activate',
          headers: { cookie },
        })
        expect(again.statusCode).toBe(409)
      },
    )
  })

  it('refuses listeners and taken addresses', async () => {
    enableMail()
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 409 }))
    await withArtistApi(
      { prefix: 'pmail-no-', username: 'pmail-no' },
      async ({ app, cookie, prisma, artist }) => {
        const taken = await app.inject({
          method: 'POST',
          url: '/api/me/mail/activate',
          headers: { cookie },
        })
        expect(taken.statusCode).toBe(409)
        await prisma.channel.deleteMany({ where: { userId: artist.id } })
        const listener = await app.inject({
          method: 'POST',
          url: '/api/me/mail/activate',
          headers: { cookie },
        })
        expect(listener.statusCode).toBe(403)
        expect(listener.json().reason).toBe('not-eligible')
        const inbox = await app.inject({
          method: 'GET',
          url: '/api/me/mail/messages',
          headers: { cookie },
        })
        expect(inbox.statusCode).toBe(404)
      },
    )
  })
})
