// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '@tahti/db'
import { RADIO_SUBMISSION_MAX_TRACKS } from '@tahti/shared'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createReadySound,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const PREFIX = 'me-radio-submissions-'

describe('My radio submissions', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let artistId: string
  let artistChannelId: string
  let artistCookie: string
  let otherChannelId: string
  let otherCookie: string
  let noChannelCookie: string
  let counter = 0

  const sound = (
    channelId = artistChannelId,
    status: 'READY' | 'PROCESSING' | 'PENDING' | 'ERROR' = 'READY',
  ) => {
    counter += 1
    return prisma.sound.create({
      data: { channelId, title: `${PREFIX}track-${counter}`, status },
    })
  }

  const submit = (payload: unknown, cookie: string | null = artistCookie) =>
    app.inject({
      method: 'POST',
      url: '/api/me/radio-submissions',
      ...(cookie ? { headers: { cookie } } : {}),
      payload: payload as object,
    })

  const list = (cookie = artistCookie) =>
    app.inject({ method: 'GET', url: '/api/me/radio-submissions', headers: { cookie } })

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: `${PREFIX}artist`,
    })
    const other = await createTestArtist(prisma, {
      email: `${PREFIX}other@example.com`,
      username: `${PREFIX}other`,
    })
    const noChannel = await createTestArtist(prisma, {
      email: `${PREFIX}nochannel@example.com`,
      username: `${PREFIX}nochannel`,
    })
    await prisma.channel.delete({ where: { id: noChannel.channel!.id } })
    artistId = artist.id
    artistChannelId = artist.channel!.id
    otherChannelId = other.channel!.id
    artistCookie = await sessionCookieFor(prisma, artist.id)
    otherCookie = await sessionCookieFor(prisma, other.id)
    noChannelCookie = await sessionCookieFor(prisma, noChannel.id)
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('requires a signed-in user', async () => {
    const read = await app.inject({ method: 'GET', url: '/api/me/radio-submissions' })
    expect(read.statusCode).toBe(401)
    const target = await sound()
    const write = await submit({ soundIds: [target.id] }, null)
    expect(write.statusCode).toBe(401)
    expect(await prisma.radioTrackSubmissionItem.count({ where: { soundId: target.id } })).toBe(0)
  })

  it('submits a ready track for review and records the batch', async () => {
    const first = await sound()
    const second = await sound()
    const res = await submit({ soundIds: [first.id, second.id], note: '  Fresh from the studio  ' })
    expect(res.statusCode).toBe(201)
    const body = res.json()
    expect(body.items).toHaveLength(2)
    expect(
      body.items.map((i: { sound: { id: string }; positionInBatch: number; status: string }) => [
        i.sound.id,
        i.positionInBatch,
        i.status,
      ]),
    ).toEqual([
      [first.id, 0, 'PENDING'],
      [second.id, 1, 'PENDING'],
    ])

    const batch = await prisma.radioTrackSubmissionBatch.findUniqueOrThrow({
      where: { id: body.batchId },
      include: { items: { orderBy: { positionInBatch: 'asc' } } },
    })
    expect(batch).toMatchObject({
      submitterId: artistId,
      channelId: artistChannelId,
      note: 'Fresh from the studio',
    })
    expect(batch.items.map((i) => [i.soundId, i.status])).toEqual([
      [first.id, 'PENDING'],
      [second.id, 'PENDING'],
    ])
  })

  it('stores no note when it is blank or omitted', async () => {
    const blank = await sound()
    const omitted = await sound()
    const a = await submit({ soundIds: [blank.id], note: '   ' })
    const b = await submit({ soundIds: [omitted.id] })
    expect(a.statusCode).toBe(201)
    expect(b.statusCode).toBe(201)
    for (const res of [a, b]) {
      const batch = await prisma.radioTrackSubmissionBatch.findUniqueOrThrow({
        where: { id: res.json().batchId },
      })
      expect(batch.note).toBeNull()
    }
  })

  it('collapses duplicate ids in one request', async () => {
    const target = await sound()
    const res = await submit({ soundIds: [target.id, target.id, target.id] })
    expect(res.statusCode).toBe(201)
    expect(res.json().items).toHaveLength(1)
    expect(await prisma.radioTrackSubmissionItem.count({ where: { soundId: target.id } })).toBe(1)
  })

  it('rejects malformed bodies', async () => {
    const target = await sound()
    const bad: unknown[] = [
      {},
      { soundIds: [] },
      { soundIds: [''] },
      { soundIds: [42] },
      { soundIds: target.id },
      { soundIds: [target.id], note: 'x'.repeat(501) },
      { soundIds: Array.from({ length: RADIO_SUBMISSION_MAX_TRACKS + 1 }, (_, i) => `id-${i}`) },
    ]
    for (const payload of bad) {
      const res = await submit(payload)
      expect(res.statusCode, JSON.stringify(payload)).toBe(400)
    }
    expect(await prisma.radioTrackSubmissionItem.count({ where: { soundId: target.id } })).toBe(0)
  })

  it('refuses tracks that are not ready, not mine, or unknown', async () => {
    const processing = await sound(artistChannelId, 'PROCESSING')
    const errored = await sound(artistChannelId, 'ERROR')
    const ready = await sound()
    const theirs = await createReadySound(prisma, otherChannelId, `${PREFIX}theirs`)

    for (const ids of [[processing.id], [errored.id], [theirs.id], ['ghost-sound']]) {
      const res = await submit({ soundIds: ids })
      expect(res.statusCode, ids.join()).toBe(400)
      expect(res.json().error).toBe('Every track must be a READY sound item you own')
    }
    const mixed = await submit({ soundIds: [ready.id, theirs.id] })
    expect(mixed.statusCode).toBe(400)
    expect(
      await prisma.radioTrackSubmissionItem.count({
        where: { soundId: { in: [processing.id, errored.id, theirs.id, ready.id] } },
      }),
    ).toBe(0)
  })

  it('refuses a track that is already waiting for review, but allows it again once reviewed', async () => {
    const target = await sound()
    expect((await submit({ soundIds: [target.id] })).statusCode).toBe(201)

    const again = await submit({ soundIds: [target.id] })
    expect(again.statusCode).toBe(409)
    expect(again.json().error).toBe('One or more tracks are already awaiting review')
    const fresh = await sound()
    const partial = await submit({ soundIds: [fresh.id, target.id] })
    expect(partial.statusCode).toBe(409)
    expect(await prisma.radioTrackSubmissionItem.count({ where: { soundId: fresh.id } })).toBe(0)

    await prisma.radioTrackSubmissionItem.updateMany({
      where: { soundId: target.id },
      data: { status: 'REJECTED', rejectionNote: 'Try a cleaner master' },
    })
    const retry = await submit({ soundIds: [target.id] })
    expect(retry.statusCode).toBe(201)
    expect(await prisma.radioTrackSubmissionItem.count({ where: { soundId: target.id } })).toBe(2)
  })

  it('answers 404 for a user without a channel', async () => {
    const res = await submit({ soundIds: ['anything'] }, noChannelCookie)
    expect(res.statusCode).toBe(404)
    expect(res.json().error).toBe('Channel not found')
  })

  it('lists only my submissions, newest first, showing the note only on rejections', async () => {
    const mine = await sound()
    const theirs = await createReadySound(prisma, otherChannelId, `${PREFIX}others-track`)
    const batch = await prisma.radioTrackSubmissionBatch.create({
      data: {
        submitterId: artistId,
        channelId: artistChannelId,
        note: 'listing batch',
        items: {
          create: {
            soundId: mine.id,
            positionInBatch: 0,
            status: 'APPROVED',
            rejectionNote: 'stale',
          },
        },
      },
      include: { items: true },
    })
    await submit({ soundIds: [theirs.id] }, otherCookie)

    const res = await list()
    expect(res.statusCode).toBe(200)
    const { items } = res.json() as {
      items: Array<{
        id: string
        status: string
        rejectionNote: string | null
        batchNote: string | null
        sound: { id: string; title: string }
      }>
    }
    expect(items.some((i) => i.sound.id === theirs.id)).toBe(false)
    expect(items.every((i) => i.sound.title.startsWith(PREFIX))).toBe(true)
    expect(items.map((i) => i.id)).toContain(batch.items[0].id)

    const approved = items.find((i) => i.id === batch.items[0].id)!
    expect(approved).toMatchObject({
      status: 'APPROVED',
      rejectionNote: null,
      batchNote: 'listing batch',
    })
    const rejected = items.find((i) => i.rejectionNote === 'Try a cleaner master')
    expect(rejected?.status).toBe('REJECTED')

    const mineOnly = await list(otherCookie)
    expect(
      (mineOnly.json().items as Array<{ sound: { id: string } }>).map((i) => i.sound.id),
    ).toEqual([theirs.id])
  })

  it('is newest first and capped at forty entries', async () => {
    const filler = await createTestArtist(prisma, {
      email: `${PREFIX}filler@example.com`,
      username: `${PREFIX}filler`,
    })
    const fillerCookie = await sessionCookieFor(prisma, filler.id)
    const channelId = filler.channel!.id
    const start = Date.now() - 3_600_000
    for (let i = 0; i < 42; i += 1) {
      const s = await sound(channelId)
      await prisma.radioTrackSubmissionBatch.create({
        data: {
          submitterId: filler.id,
          channelId,
          items: {
            create: {
              soundId: s.id,
              positionInBatch: 0,
              createdAt: new Date(start + i * 1000),
            },
          },
        },
      })
    }
    const res = await list(fillerCookie)
    const items = res.json().items as Array<{ createdAt: string }>
    expect(items).toHaveLength(40)
    const stamps = items.map((i) => new Date(i.createdAt).getTime())
    expect(stamps).toEqual([...stamps].sort((a, b) => b - a))
    expect(stamps[0]).toBe(start + 41 * 1000)
  })
})
