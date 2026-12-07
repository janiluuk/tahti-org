// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createReadySound,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const PREFIX = 'me-radio-submit-'

describe('/api/me/radio-submissions', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let cookie: string
  let userId: string
  let mine: string[]
  let pendingSound: string
  let othersSound: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const a = await createTestArtist(prisma, {
      email: `${PREFIX}a@example.com`,
      username: 'radio-sub-a',
    })
    const b = await createTestArtist(prisma, {
      email: `${PREFIX}b@example.com`,
      username: 'radio-sub-b',
    })
    userId = a.id
    cookie = await sessionCookieFor(prisma, a.id)
    mine = []
    for (const title of ['One', 'Two', 'Three', 'Four', 'Five', 'Six']) {
      mine.push((await createReadySound(prisma, a.channel!.id, title)).id)
    }
    const pending = await createReadySound(prisma, a.channel!.id, 'Still encoding')
    await prisma.sound.update({ where: { id: pending.id }, data: { status: 'PROCESSING' } })
    pendingSound = pending.id
    othersSound = (await createReadySound(prisma, b.channel!.id, 'Not mine')).id
  })

  afterAll(async () => {
    await prisma.radioTrackSubmissionBatch.deleteMany({ where: { submitterId: userId } })
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  const submit = (soundIds: string[], note?: string) =>
    app.inject({
      method: 'POST',
      url: '/api/me/radio-submissions',
      headers: { cookie },
      payload: { soundIds, ...(note !== undefined ? { note } : {}) },
    })

  it('submits own READY tracks as one batch, in order, with the note', async () => {
    const res = await submit([mine[1]!, mine[0]!, mine[1]!], '  For the night block  ')
    expect(res.statusCode).toBe(201)
    const body = res.json() as {
      batchId: string
      items: Array<{ positionInBatch: number; status: string; sound: { id: string } }>
    }
    const order = [...body.items].sort((a, b) => a.positionInBatch - b.positionInBatch)
    expect(order.map((i) => i.sound.id)).toEqual([mine[1], mine[0]])
    expect(order.every((i) => i.status === 'PENDING')).toBe(true)

    const list = await app.inject({
      method: 'GET',
      url: '/api/me/radio-submissions',
      headers: { cookie },
    })
    const { items } = list.json() as {
      items: Array<{ batchNote: string | null; rejectionNote: unknown }>
    }
    expect(items).toHaveLength(2)
    expect(items[0]!.batchNote).toBe('For the night block')
    expect(items[0]!.rejectionNote).toBeNull()
  })

  it('refuses tracks already awaiting review', async () => {
    expect((await submit([mine[0]!])).statusCode).toBe(409)
  })

  it('refuses unfinished, foreign and too many tracks', async () => {
    expect((await submit([pendingSound])).statusCode).toBe(400)
    expect((await submit([othersSound])).statusCode).toBe(400)
    expect((await submit([])).statusCode).toBe(400)
    expect((await submit(mine)).statusCode).toBe(400)
  })

  it('shows the board’s note only on rejected tracks', async () => {
    await prisma.radioTrackSubmissionItem.updateMany({
      where: { soundId: mine[0]! },
      data: { status: 'REJECTED', rejectionNote: 'Too quiet', reviewedAt: new Date() },
    })
    await prisma.radioTrackSubmissionItem.updateMany({
      where: { soundId: mine[1]! },
      data: { status: 'APPROVED', rejectionNote: 'leftover', reviewedAt: new Date() },
    })
    const list = await app.inject({
      method: 'GET',
      url: '/api/me/radio-submissions',
      headers: { cookie },
    })
    const { items } = list.json() as {
      items: Array<{ status: string; rejectionNote: string | null; sound: { id: string } }>
    }
    const byId = Object.fromEntries(items.map((i) => [i.sound.id, i]))
    expect(byId[mine[0]!]).toMatchObject({ status: 'REJECTED', rejectionNote: 'Too quiet' })
    expect(byId[mine[1]!]).toMatchObject({ status: 'APPROVED', rejectionNote: null })
    expect((await submit([mine[0]!])).statusCode).toBe(201)
  })
})
