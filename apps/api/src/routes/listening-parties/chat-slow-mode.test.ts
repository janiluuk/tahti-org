// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'
import { createPartyRelease, insertParty } from '../../test/listening-party-fixtures.js'

const PREFIX = 'lp-slow-mode-'
const HOUR = 60 * 60 * 1000

type Artist = Awaited<ReturnType<typeof createTestArtist>>

describe('listening party chat slow mode', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let host: Artist
  let other: Artist
  let hostCookie: string
  let otherCookie: string
  let releaseId: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    host = await createTestArtist(prisma, {
      email: `${PREFIX}host@example.com`,
      username: 'lp-slow-host',
      tier: 'ARTIST',
    })
    other = await createTestArtist(prisma, {
      email: `${PREFIX}other@example.com`,
      username: 'lp-slow-other',
      tier: 'ARTIST',
    })
    hostCookie = await sessionCookieFor(prisma, host.id)
    otherCookie = await sessionCookieFor(prisma, other.id)
    releaseId = (await createPartyRelease(prisma, host.id, 'Slow Album')).id
  })

  beforeEach(async () => {
    await prisma.listeningParty.deleteMany({ where: { hostUserId: host.id } })
    await prisma.chatMessage.deleteMany({ where: { channelId: host.channel!.id } })
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  function partyAt(startAt: Date, canceledAt: Date | null = null) {
    return insertParty(
      prisma,
      { id: host.id, channelId: host.channel!.id },
      releaseId,
      startAt,
      canceledAt,
    )
  }

  function setSlowMode(id: string, seconds: unknown, cookie = hostCookie) {
    return app.inject({
      method: 'PUT',
      url: `/api/me/listening-parties/${id}/chat-slow-mode`,
      headers: { cookie },
      payload: { seconds },
    })
  }

  function publish(text: string, opts: { fingerprint?: string; meta?: object } = {}) {
    return app.inject({
      method: 'POST',
      url: '/api/chat/message',
      payload: {
        channel: `channel:${host.channel!.slug}`,
        user: `listener#${opts.fingerprint ?? 'fp-listener'}`,
        data: { text },
        meta: { channelId: host.channel!.id, ...opts.meta },
      },
    })
  }

  const refusedSlow = { error: { code: 403, message: 'slow_mode' } }

  describe('PUT /api/me/listening-parties/:id/chat-slow-mode', () => {
    it('sets it on a scheduled or live party and shows it in the DTO', async () => {
      const scheduled = await partyAt(new Date(Date.now() + HOUR))
      const res = await setSlowMode(scheduled.id, 15)
      expect(res.statusCode).toBe(200)
      expect(res.json()).toMatchObject({ state: 'SCHEDULED', chatSlowModeSec: 15 })

      const live = await partyAt(new Date(Date.now() - 60_000))
      expect((await setSlowMode(live.id, 30)).json()).toMatchObject({
        state: 'LIVE',
        chatSlowModeSec: 30,
      })
      expect((await setSlowMode(live.id, 0)).json()).toMatchObject({ chatSlowModeSec: 0 })
    })

    it('only takes 0, 5, 15 or 30', async () => {
      const party = await partyAt(new Date(Date.now() + HOUR))
      for (const seconds of [10, -5, 60, '15', null]) {
        expect((await setSlowMode(party.id, seconds)).statusCode).toBe(400)
      }
    })

    it('answers 403 to someone else and 409 once ended or canceled', async () => {
      const party = await partyAt(new Date(Date.now() + HOUR))
      expect((await setSlowMode(party.id, 5, otherCookie)).statusCode).toBe(403)
      const ended = await partyAt(new Date(Date.now() - 3 * HOUR))
      const canceled = await partyAt(new Date(Date.now() + 2 * HOUR), new Date())
      expect((await setSlowMode(ended.id, 5)).statusCode).toBe(409)
      expect((await setSlowMode(canceled.id, 5)).statusCode).toBe(409)
    })
  })

  describe('POST /api/chat/message during a live party', () => {
    it('refuses a second message inside the window, per sender', async () => {
      const party = await partyAt(new Date(Date.now() - 60_000))
      await setSlowMode(party.id, 15)

      expect((await publish('first')).json()).toHaveProperty('result')
      expect((await publish('too soon')).json()).toEqual(refusedSlow)
      expect((await publish('someone else', { fingerprint: 'fp-other' })).json()).toHaveProperty(
        'result',
      )
    })

    it('knows a signed-in sender by account across fingerprints', async () => {
      const party = await partyAt(new Date(Date.now() - 60_000))
      await setSlowMode(party.id, 5)
      const meta = { userId: other.id }
      expect((await publish('one', { fingerprint: 'fp-a', meta })).json()).toHaveProperty('result')
      expect((await publish('two', { fingerprint: 'fp-b', meta })).json()).toEqual(refusedSlow)
    })

    it('lets the sender post again once the window has passed', async () => {
      const party = await partyAt(new Date(Date.now() - 60_000))
      await setSlowMode(party.id, 5)
      await publish('first')
      await prisma.chatMessage.updateMany({
        where: { channelId: host.channel!.id },
        data: { createdAt: new Date(Date.now() - 6_000) },
      })
      expect((await publish('later')).json()).toHaveProperty('result')
    })

    it('does not hold back the host or moderators', async () => {
      const party = await partyAt(new Date(Date.now() - 60_000))
      await setSlowMode(party.id, 30)
      for (const meta of [{ userId: host.id }, { channelRole: 'moderator' }]) {
        await publish('a', { fingerprint: 'fp-staff', meta })
        expect((await publish('b', { fingerprint: 'fp-staff', meta })).json()).toHaveProperty(
          'result',
        )
      }
    })

    it('applies only while the party is live', async () => {
      const scheduled = await partyAt(new Date(Date.now() + HOUR))
      await setSlowMode(scheduled.id, 30)
      await publish('before')
      expect((await publish('before again')).json()).toHaveProperty('result')

      const ended = await partyAt(new Date(Date.now() - 3 * HOUR))
      await prisma.listeningParty.update({ where: { id: ended.id }, data: { chatSlowModeSec: 30 } })
      expect((await publish('after')).json()).toHaveProperty('result')
    })
  })
})
