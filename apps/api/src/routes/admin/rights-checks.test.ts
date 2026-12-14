// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const PREFIX = 'rights-checks-'

describe('copyright hold', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let boardCookie: string
  let artistCookie: string
  let artistId: string
  let soundId: string
  let soundCheckId: string
  let releaseId: string
  let releaseCheckId: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await prisma.release.deleteMany({ where: { user: { email: { startsWith: PREFIX } } } })
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const board = await createTestArtist(prisma, {
      email: `${PREFIX}board@example.com`,
      username: `${PREFIX}board`,
      isBoard: true,
    })
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: `${PREFIX}artist`,
      displayName: 'Rights Artist',
    })
    artistId = artist.id
    boardCookie = await sessionCookieFor(prisma, board.id)
    artistCookie = await sessionCookieFor(prisma, artist.id)
    const sound = await prisma.sound.create({
      data: {
        channelId: artist.channel!.id,
        title: 'Burning',
        status: 'PROCESSING',
        rightsState: 'HELD',
        rawKey: 'raw/x/burning.wav',
      },
    })
    soundId = sound.id
    soundCheckId = (
      await prisma.rightsCheck.create({
        data: {
          subjectType: 'SOUND',
          subjectId: sound.id,
          soundId: sound.id,
          ownerUserId: artist.id,
          title: 'Burning',
          contentType: 'TRACK',
          provider: 'acoustid',
          outcome: 'MATCH',
          blocking: true,
          topScore: 0.97,
          matches: { acoustidId: 'a', score: 0.97, title: 'Burning', artist: 'Someone Else' },
          signals: { storeMarkers: ['Beatport'], label: 'Big Label' },
        },
      })
    ).id
    const release = await prisma.release.create({
      data: {
        userId: artist.id,
        title: 'Held EP',
        type: 'EP',
        releaseDate: new Date('2026-01-01'),
        smartLinkSlug: `${PREFIX}${Date.now()}`,
        tracks: { create: [{ position: 1, title: 'Lifted', status: 'READY' }] },
      },
      include: { tracks: true },
    })
    releaseId = release.id
    releaseCheckId = (
      await prisma.rightsCheck.create({
        data: {
          subjectType: 'RELEASE_TRACK',
          subjectId: release.tracks[0]!.id,
          ownerUserId: artist.id,
          title: 'Lifted',
          contentType: 'TRACK',
          provider: 'acoustid',
          outcome: 'MATCH',
          blocking: true,
          topScore: 0.9,
        },
      })
    ).id
  })

  afterAll(async () => {
    await prisma.auditLog.deleteMany({
      where: { targetId: artistId, action: 'RIGHTS_CHECK_CLEAR' },
    })
    await prisma.release.deleteMany({ where: { user: { email: { startsWith: PREFIX } } } })
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('lists held tracks with what they matched, for the board only', async () => {
    const denied = await app.inject({
      method: 'GET',
      url: '/api/admin/rights-checks',
      headers: { cookie: artistCookie },
    })
    expect(denied.statusCode).toBe(403)

    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/rights-checks?view=held',
      headers: { cookie: boardCookie },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    const item = body.items.find((row: { id: string }) => row.id === soundCheckId)
    expect(item).toMatchObject({
      title: 'Burning',
      outcome: 'MATCH',
      rightsState: 'HELD',
      match: { title: 'Burning', artist: 'Someone Else' },
      signals: { label: 'Big Label', storeMarkers: ['Beatport'] },
      owner: { username: `${PREFIX}artist`, displayName: 'Rights Artist' },
    })
    expect(body.heldCount).toBeGreaterThanOrEqual(1)
    expect(body.counts.MATCH).toBeGreaterThanOrEqual(2)
  })

  it('tells the upload tray a held track has settled without being released', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/me/sound/processing?ids=${soundId}`,
      headers: { cookie: artistCookie },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.processing.map((row: { id: string }) => row.id)).not.toContain(soundId)
    expect(body.settled).toEqual([
      expect.objectContaining({ id: soundId, status: 'ERROR', rightsState: 'HELD' }),
    ])
    expect(body.settled[0].processingError).toContain('Not released')
  })

  it('will not publish a release while one of its tracks is held', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/me/releases/${releaseId}`,
      headers: { cookie: artistCookie },
      payload: { state: 'PUBLISHED' },
    })
    expect(res.statusCode).toBe(409)
    expect(res.json()).toMatchObject({ code: 'RIGHTS_HELD' })
    expect(res.json().error).toContain('"Lifted"')
  })

  it('lets the board clear a hold, logged in the audit trail', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/admin/rights-checks/${releaseCheckId}/clear`,
      headers: { cookie: boardCookie },
    })
    expect(res.statusCode).toBe(200)
    expect(
      await prisma.auditLog.count({ where: { action: 'RIGHTS_CHECK_CLEAR', targetId: artistId } }),
    ).toBe(1)

    const publish = await app.inject({
      method: 'PATCH',
      url: `/api/me/releases/${releaseId}`,
      headers: { cookie: artistCookie },
      payload: { state: 'PUBLISHED' },
    })
    expect(publish.statusCode).toBe(200)
  })

  it('clears a held upload and keeps it unreleased until the worker releases it', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/admin/rights-checks/${soundCheckId}/clear`,
      headers: { cookie: boardCookie },
    })
    expect(res.statusCode).toBe(200)
    const check = await prisma.rightsCheck.findUnique({ where: { id: soundCheckId } })
    expect(check?.clearedAt).not.toBeNull()
    const sound = await prisma.sound.findUnique({ where: { id: soundId } })
    expect(sound?.status).toBe('PROCESSING')
  })
})
