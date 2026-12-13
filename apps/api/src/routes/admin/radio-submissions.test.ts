// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { prisma } from '@tahti/db'
import { TAHTI_RADIO_SLUG } from '@tahti/shared'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createTahtiRadioChannel,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

vi.mock('../../lib/minio.js', () => ({
  presignedGetUrl: vi.fn(async (key: string) => `https://minio.test/get/${key}`),
  objectExists: vi.fn(async () => true),
}))

const PREFIX = 'admin-radio-submissions-'

describe('Admin radio submissions', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let boardCookie: string
  let boardId: string
  let memberCookie: string
  let artistId: string
  let artistChannelId: string
  let radioChannelId: string
  let counter = 0

  const removeRadioChannel = async () => {
    const stale = await prisma.user.findUnique({ where: { username: TAHTI_RADIO_SLUG } })
    if (stale) {
      await cleanupUsersByEmailPrefix(prisma, stale.email.slice(0, stale.email.indexOf('@') + 1))
    }
  }

  const submit = async (
    opts: {
      title?: string
      status?: 'PENDING' | 'APPROVED' | 'REJECTED'
      soundStatus?: 'READY' | 'PROCESSING'
      isPublic?: boolean
      note?: string
      artistName?: string | null
      keys?: { mp3Key: string | null; flacKey: string | null }
    } = {},
  ) => {
    counter += 1
    const sound = await prisma.sound.create({
      data: {
        channelId: artistChannelId,
        title: opts.title ?? `${PREFIX}track-${counter}`,
        status: opts.soundStatus ?? 'READY',
        isPublic: opts.isPublic ?? true,
        artistName: opts.artistName ?? null,
        mp3Key: opts.keys ? opts.keys.mp3Key : `mp3/${PREFIX}${counter}.mp3`,
        flacKey: opts.keys ? opts.keys.flacKey : null,
      },
    })
    const batch = await prisma.radioTrackSubmissionBatch.create({
      data: {
        submitterId: artistId,
        channelId: artistChannelId,
        note: opts.note,
        items: {
          create: { soundId: sound.id, positionInBatch: 0, status: opts.status ?? 'PENDING' },
        },
      },
      include: { items: true },
    })
    return { itemId: batch.items[0].id, soundId: sound.id, batchId: batch.id }
  }

  const call = (
    method: 'GET' | 'POST',
    url: string,
    cookie: string | null = boardCookie,
    payload?: object,
  ) =>
    app.inject({
      method,
      url,
      ...(cookie ? { headers: { cookie } } : {}),
      ...(payload ? { payload } : {}),
    })

  const item = (id: string) => prisma.radioTrackSubmissionItem.findUniqueOrThrow({ where: { id } })

  const rotation = (soundId: string) =>
    prisma.curatedRotationItem.findMany({ where: { channelId: radioChannelId, soundId } })

  const notices = (type: 'RADIO_SUBMISSION_ACCEPTED' | 'RADIO_SUBMISSION_REJECTED') =>
    prisma.notification.findMany({ where: { userId: artistId, type } })

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const board = await createTestArtist(prisma, {
      email: `${PREFIX}board@example.com`,
      username: `${PREFIX}board`,
      isBoard: true,
      isMember: true,
    })
    const member = await createTestArtist(prisma, {
      email: `${PREFIX}member@example.com`,
      username: `${PREFIX}member`,
      isMember: true,
    })
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: `${PREFIX}artist`,
      displayName: 'Submitting Artist',
    })
    boardId = board.id
    artistId = artist.id
    artistChannelId = artist.channel!.id
    boardCookie = await sessionCookieFor(prisma, board.id)
    memberCookie = await sessionCookieFor(prisma, member.id)
    await removeRadioChannel()
  })

  afterAll(async () => {
    await removeRadioChannel()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('requires a signed-in board member on every route', async () => {
    const { itemId } = await submit()
    const calls = [
      ['GET', '/api/admin/radio-submissions'],
      ['GET', `/api/admin/radio-submissions/${itemId}/audio`],
      ['POST', `/api/admin/radio-submissions/${itemId}/approve`],
      ['POST', `/api/admin/radio-submissions/${itemId}/reject`],
    ] as const
    for (const [method, url] of calls) {
      expect((await call(method, url, null)).statusCode, `${method} ${url}`).toBe(401)
      expect((await call(method, url, memberCookie)).statusCode, `${method} ${url}`).toBe(403)
    }
    expect((await item(itemId)).status).toBe('PENDING')
  })

  it('lists pending submissions by default and filters by status', async () => {
    const pending = await submit({ title: `${PREFIX}list-pending`, note: 'Please consider' })
    const approved = await submit({ title: `${PREFIX}list-approved`, status: 'APPROVED' })
    const rejected = await submit({ title: `${PREFIX}list-rejected`, status: 'REJECTED' })

    const ours = async (query: string) => {
      const res = await call('GET', `/api/admin/radio-submissions${query}`)
      expect(res.statusCode).toBe(200)
      return (res.json().items as Array<{ id: string; sound: { title: string } }>).filter((i) =>
        i.sound.title.startsWith(`${PREFIX}list-`),
      )
    }

    const defaults = await ours('')
    expect(defaults.map((i) => i.id)).toEqual([pending.itemId])
    expect(defaults[0]).toMatchObject({
      status: 'PENDING',
      positionInBatch: 0,
      batchId: pending.batchId,
      batchNote: 'Please consider',
      submitter: { id: artistId, username: `${PREFIX}artist`, displayName: 'Submitting Artist' },
      sound: { id: pending.soundId },
    })
    expect((await ours('?status=APPROVED')).map((i) => i.id)).toEqual([approved.itemId])
    expect((await ours('?status=REJECTED')).map((i) => i.id)).toEqual([rejected.itemId])
    expect((await ours('?status=BOGUS')).map((i) => i.id)).toEqual([pending.itemId])
  })

  it('gives the auditor a playable url, preferring flac, and names the artist', async () => {
    const mp3Only = await submit({ artistName: 'Stage Name' })
    const res = await call('GET', `/api/admin/radio-submissions/${mp3Only.itemId}/audio`)
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({
      soundId: mp3Only.soundId,
      artistName: 'Stage Name',
      audioUrl: expect.stringContaining('https://minio.test/get/mp3/'),
    })

    const lossless = await submit({
      keys: { mp3Key: 'mp3/lossless.mp3', flacKey: 'flac/lossless.flac' },
    })
    const flac = await call('GET', `/api/admin/radio-submissions/${lossless.itemId}/audio`)
    expect(flac.json().audioUrl).toBe('https://minio.test/get/flac/lossless.flac')
    expect(flac.json().artistName).toBe('Submitting Artist')
  })

  it('answers 404 for an unknown submission or a track without audio', async () => {
    const unknown = await call('GET', '/api/admin/radio-submissions/nope/audio')
    expect(unknown.statusCode).toBe(404)
    expect(unknown.json().error).toBe('Submission not found')

    const silent = await submit({ keys: { mp3Key: null, flacKey: null } })
    const res = await call('GET', `/api/admin/radio-submissions/${silent.itemId}/audio`)
    expect(res.statusCode).toBe(404)
    expect(res.json().error).toBe('No playable audio')
  })

  it('cannot approve while Tahti Radio does not exist, or an unknown submission', async () => {
    const { itemId } = await submit()
    const missing = await call('POST', '/api/admin/radio-submissions/nope/approve')
    expect(missing.statusCode).toBe(404)
    expect(missing.json().error).toBe('Submission not found')

    const noRadio = await call('POST', `/api/admin/radio-submissions/${itemId}/approve`)
    expect(noRadio.statusCode).toBe(404)
    expect(noRadio.json().error).toBe('Tahti Radio channel not found')
    expect((await item(itemId)).status).toBe('PENDING')

    radioChannelId = (await createTahtiRadioChannel(prisma)).channel!.id
  })

  it('refuses to approve a track that is not ready or already reviewed', async () => {
    const processing = await submit({ soundStatus: 'PROCESSING' })
    const notReady = await call('POST', `/api/admin/radio-submissions/${processing.itemId}/approve`)
    expect(notReady.statusCode).toBe(400)
    expect(notReady.json().error).toBe('Track is not ready to add')
    expect((await item(processing.itemId)).status).toBe('PENDING')
    expect(await rotation(processing.soundId)).toHaveLength(0)

    const done = await submit({ status: 'APPROVED' })
    const again = await call('POST', `/api/admin/radio-submissions/${done.itemId}/approve`)
    expect(again.statusCode).toBe(409)
    expect(again.json().error).toBe('Submission already reviewed')
    expect(await rotation(done.soundId)).toHaveLength(0)
  })

  it('approves into the rotation at the end, makes the track public and notifies the artist', async () => {
    const last = await prisma.curatedRotationItem.findFirst({
      where: { channelId: radioChannelId },
      orderBy: { position: 'desc' },
    })
    const first = await submit({ isPublic: false, title: `${PREFIX}approve-me` })

    const res = await call('POST', `/api/admin/radio-submissions/${first.itemId}/approve`)
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ ok: true })

    const rows = await rotation(first.soundId)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      position: (last?.position ?? -1) + 1,
      addedById: boardId,
    })
    expect(await item(first.itemId)).toMatchObject({
      status: 'APPROVED',
      reviewedById: boardId,
      rejectionNote: null,
    })
    expect((await item(first.itemId)).reviewedAt).not.toBeNull()
    const sound = await prisma.sound.findUniqueOrThrow({ where: { id: first.soundId } })
    expect(sound.isPublic).toBe(true)
    const accepted = (await notices('RADIO_SUBMISSION_ACCEPTED')).filter((n) =>
      n.title.includes('approve-me'),
    )
    expect(accepted).toHaveLength(1)

    const second = await submit()
    await call('POST', `/api/admin/radio-submissions/${second.itemId}/approve`)
    const [secondRow] = await rotation(second.soundId)
    expect(secondRow.position).toBe(rows[0].position + 1)
  })

  it('does not duplicate a track that is already in the rotation', async () => {
    const { itemId, soundId } = await submit()
    await prisma.curatedRotationItem.create({
      data: { channelId: radioChannelId, soundId, position: 50_000, addedById: boardId },
    })
    const res = await call('POST', `/api/admin/radio-submissions/${itemId}/approve`)
    expect(res.statusCode).toBe(200)
    const rows = await rotation(soundId)
    expect(rows).toHaveLength(1)
    expect(rows[0].position).toBe(50_000)
    expect((await item(itemId)).status).toBe('APPROVED')
  })

  it('rejects a submission, removes it from the rotation and only notifies with a note', async () => {
    const silent = await submit()
    await prisma.curatedRotationItem.create({
      data: {
        channelId: radioChannelId,
        soundId: silent.soundId,
        position: 50_001,
        addedById: boardId,
      },
    })
    const noNote = await call(
      'POST',
      `/api/admin/radio-submissions/${silent.itemId}/reject`,
      boardCookie,
      { rejectionNote: '   ' },
    )
    expect(noNote.statusCode).toBe(200)
    expect(noNote.json()).toEqual({ ok: true, notified: false })
    expect(await item(silent.itemId)).toMatchObject({
      status: 'REJECTED',
      rejectionNote: null,
      reviewedById: boardId,
    })
    expect(await rotation(silent.soundId)).toHaveLength(0)

    const before = (await notices('RADIO_SUBMISSION_REJECTED')).length
    const noted = await submit({ title: `${PREFIX}reject-me` })
    const withNote = await call(
      'POST',
      `/api/admin/radio-submissions/${noted.itemId}/reject`,
      boardCookie,
      { rejectionNote: '  Audio clips at 0:42  ' },
    )
    expect(withNote.statusCode).toBe(200)
    expect(withNote.json()).toEqual({ ok: true, notified: true })
    expect((await item(noted.itemId)).rejectionNote).toBe('Audio clips at 0:42')
    const after = await notices('RADIO_SUBMISSION_REJECTED')
    expect(after).toHaveLength(before + 1)
    expect(after.some((n) => n.title.includes('reject-me'))).toBe(true)

    const bodyless = await submit()
    const noBody = await call('POST', `/api/admin/radio-submissions/${bodyless.itemId}/reject`)
    expect(noBody.statusCode).toBe(200)
    expect(noBody.json()).toEqual({ ok: true, notified: false })
  })

  it('validates and guards the reject call', async () => {
    const { itemId } = await submit()
    const tooLong = await call(
      'POST',
      `/api/admin/radio-submissions/${itemId}/reject`,
      boardCookie,
      { rejectionNote: 'x'.repeat(1001) },
    )
    expect(tooLong.statusCode).toBe(400)
    expect((await item(itemId)).status).toBe('PENDING')

    const unknown = await call('POST', '/api/admin/radio-submissions/nope/reject', boardCookie, {})
    expect(unknown.statusCode).toBe(404)

    const ok = await call('POST', `/api/admin/radio-submissions/${itemId}/reject`, boardCookie, {})
    expect(ok.statusCode).toBe(200)
    const twice = await call(
      'POST',
      `/api/admin/radio-submissions/${itemId}/reject`,
      boardCookie,
      {},
    )
    expect(twice.statusCode).toBe(409)
    expect(twice.json().error).toBe('Already rejected')
  })

  it('can reject a submission that was already approved', async () => {
    const { itemId, soundId } = await submit()
    await call('POST', `/api/admin/radio-submissions/${itemId}/approve`)
    expect(await rotation(soundId)).toHaveLength(1)
    const res = await call('POST', `/api/admin/radio-submissions/${itemId}/reject`, boardCookie, {
      rejectionNote: 'Changed our mind',
    })
    expect(res.statusCode).toBe(200)
    expect(await rotation(soundId)).toHaveLength(0)
    expect((await item(itemId)).status).toBe('REJECTED')
  })
})
