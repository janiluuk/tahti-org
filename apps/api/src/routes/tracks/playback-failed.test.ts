// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'

const storage = vi.hoisted(() => ({ missing: new Set<string>(), down: false }))

vi.mock('../../lib/minio.js', () => ({
  presignedGetUrl: vi.fn(async (key: string) => `https://minio.test/${key}`),
  objectExists: vi.fn(async (key: string) => (storage.down ? null : !storage.missing.has(key))),
}))

import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import { cleanupUsersByEmailPrefix, createTestArtist } from '../../test/helpers.js'

const PREFIX = 'unplayable-'

describe('POST /api/tracks/:id/playback-failed', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let channelId: string
  let ownerId: string
  let soundId: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const owner = await createTestArtist(prisma, {
      email: `${PREFIX}owner@example.com`,
      username: `${PREFIX}owner`,
    })
    ownerId = owner.id
    channelId = owner.channel!.id
  })

  beforeEach(async () => {
    storage.missing.clear()
    storage.down = false
    await prisma.sound.deleteMany({ where: { channelId } })
    soundId = (
      await prisma.sound.create({
        data: {
          channelId,
          title: `${PREFIX}track`,
          status: 'READY',
          isPublic: true,
          mp3Key: `${PREFIX}track.mp3`,
          durationSec: 120,
        },
        select: { id: true },
      })
    ).id
    await prisma.curatedRotationItem.create({
      data: { channelId, soundId, position: 0, addedById: ownerId },
    })
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  const report = () => app.inject({ method: 'POST', url: `/api/tracks/${soundId}/playback-failed` })

  it('leaves a track alone when its file is in storage', async () => {
    const res = await report()
    expect(res.statusCode).toBe(202)
    expect(res.json()).toEqual({ ok: true, unplayable: false })
    const sound = await prisma.sound.findUniqueOrThrow({ where: { id: soundId } })
    expect(sound.status).toBe('READY')
  })

  it('never takes a track down when storage cannot be asked', async () => {
    storage.down = true
    expect((await report()).json()).toEqual({ ok: true, unplayable: false })
  })

  it('takes a track with a missing file out of play and back to audition', async () => {
    storage.missing.add(`${PREFIX}track.mp3`)
    const res = await report()
    expect(res.json()).toEqual({ ok: true, unplayable: true })

    const sound = await prisma.sound.findUniqueOrThrow({ where: { id: soundId } })
    expect(sound.status).toBe('ERROR')
    expect(sound.unplayableAt).not.toBeNull()
    expect(sound.processingError).toMatch(/missing/)
    expect(await prisma.curatedRotationItem.count({ where: { soundId } })).toBe(0)
    const audition = await prisma.radioTrackSubmissionItem.findMany({
      where: { soundId },
      include: { batch: true },
    })
    expect(audition).toHaveLength(1)
    expect(audition[0]).toMatchObject({ status: 'PENDING' })
    expect(audition[0]!.batch.submitterId).toBe(ownerId)

    await report()
    expect(await prisma.radioTrackSubmissionItem.count({ where: { soundId } })).toBe(1)
  })

  it('answers 404 for a track that does not exist', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/tracks/nope/playback-failed' })
    expect(res.statusCode).toBe(404)
  })
})
