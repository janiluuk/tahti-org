// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { buildApp } from '../../server.js'
import { prisma } from '@tahti/db'
import { hashPassword } from '../../lib/password.js'

vi.mock('../../lib/minio.js', () => ({
  presignedPutUrl: vi.fn().mockResolvedValue('https://minio.test/presigned'),
  presignedGetUrl: vi.fn().mockResolvedValue('https://minio.test/get'),
  headObjectSize: vi.fn().mockResolvedValue(123456),
  s3: {},
}))

const { readObjectPrefix } = vi.hoisted(() => ({
  readObjectPrefix: vi.fn().mockResolvedValue(null),
}))
vi.mock('../../lib/object-prefix.js', () => ({ readObjectPrefix }))

vi.mock('../../lib/queue.js', () => ({
  enqueueTranscode: vi.fn().mockResolvedValue(undefined),
  mediaQueue: {},
}))

const TEST_EMAIL_PREFIX = 'complete-upload-test-'

describe('POST /api/uploads/complete', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let sessionCookie: string
  let channelSlug: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()

    await prisma.user.deleteMany({ where: { email: { startsWith: TEST_EMAIL_PREFIX } } })

    const passwordHash = await hashPassword('testpassword')
    channelSlug = 'complete-upload-testuser'
    await prisma.user.create({
      data: {
        email: `${TEST_EMAIL_PREFIX}user@example.com`,
        passwordHash,
        username: channelSlug,
        displayName: 'Complete Upload Test',
        emailVerifiedAt: new Date(),
        membership: { create: { status: 'ACTIVE', activatedAt: new Date() } },
        channel: {
          create: {
            slug: channelSlug,
            liveSourceMount: `/live/${channelSlug}`,
            liveSourcePass: 'dummypass',
            liveSourcePassHash: 'dummy',
            rtmpStreamKey: 'dummyslug__dummykey',
            rtmpStreamKeyHash: 'dummy',
          },
        },
      },
    })

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: `${TEST_EMAIL_PREFIX}user@example.com`, password: 'testpassword' },
    })
    const cookie = loginRes.cookies.find((c) => c.name === 'tahti_session')
    sessionCookie = cookie!.value
  })

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { startsWith: TEST_EMAIL_PREFIX } } })
    await app.close()
  })

  it('returns 401 without auth', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/uploads/complete',
      payload: {
        uploadId: `raw/${channelSlug}/abc123.mp3`,
        etag: 'etag123',
        title: 'My Track',
      },
    })
    expect(res.statusCode).toBe(401)
  })

  it('returns 403 for upload from another channel', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/uploads/complete',
      cookies: { tahti_session: sessionCookie },
      payload: {
        uploadId: 'raw/other-channel/abc123.mp3',
        etag: 'etag123',
        title: 'My Track',
      },
    })
    expect(res.statusCode).toBe(403)
  })

  it('refuses a file that is not audio, and creates no Sound', async () => {
    readObjectPrefix.mockResolvedValueOnce(new TextEncoder().encode('%PDF-1.7 not a song'))
    const uploadId = `raw/${channelSlug}/sneaky.mp3`
    const res = await app.inject({
      method: 'POST',
      url: '/api/uploads/complete',
      cookies: { tahti_session: sessionCookie },
      payload: { uploadId, etag: 'etag123', title: 'Sneaky' },
    })
    expect(res.statusCode).toBe(415)
    expect(res.json()).toMatchObject({ error: 'not_audio' })
    expect(await prisma.sound.count({ where: { rawKey: uploadId } })).toBe(0)
  })

  it('accepts a file that starts like audio', async () => {
    readObjectPrefix.mockResolvedValueOnce(Uint8Array.from([0x49, 0x44, 0x33, 4, 0, 0]))
    const res = await app.inject({
      method: 'POST',
      url: '/api/uploads/complete',
      cookies: { tahti_session: sessionCookie },
      payload: { uploadId: `raw/${channelSlug}/real.mp3`, etag: 'etag123', title: 'Real' },
    })
    expect(res.statusCode).toBe(201)
  })

  it('creates Sound and enqueues job', async () => {
    const uploadId = `raw/${channelSlug}/validfile.mp3`
    const res = await app.inject({
      method: 'POST',
      url: '/api/uploads/complete',
      cookies: { tahti_session: sessionCookie },
      payload: { uploadId, etag: 'etag123', title: 'Test Track' },
    })
    expect(res.statusCode).toBe(201)
    const body = res.json()
    expect(body.itemId).toBeDefined()
    expect(body.status).toBe('pending')

    const item = await prisma.sound.findUnique({ where: { id: body.itemId } })
    expect(item).not.toBeNull()
    expect(item!.title).toBe('Test Track')
    expect(item!.status).toBe('PENDING')
    expect(item!.contentType).toBe('TRACK')
    expect(item!.license).toBe('ALL_RIGHTS_RESERVED')
    expect(item!.genre).toBe('Electronic')
    // Ground-truth size from storage (headObjectSize), never trusted from the client.
    expect(item!.fileSizeBytes).toBe(BigInt(123456))
    expect(item!.isPublic).toBe(true)
    // fallbackAutoEnroll defaults to true and the rotation starts empty.
    expect(item!.isFallback).toBe(true)
  })

  it('keeps a private upload out of the public pages and the rotation', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/uploads/complete',
      cookies: { tahti_session: sessionCookie },
      payload: {
        uploadId: `raw/${channelSlug}/private-first.mp3`,
        etag: 'etag-private',
        title: 'Private first track',
        metadata: { isPublic: false, isFallback: false },
      },
    })
    expect(res.statusCode).toBe(201)
    const item = await prisma.sound.findUnique({ where: { id: res.json().itemId } })
    expect(item!.isPublic).toBe(false)
    expect(item!.isFallback).toBe(false)
  })

  it('respects an explicit metadata.isFallback over the auto-enroll default', async () => {
    const uploadId = `raw/${channelSlug}/explicit-fallback.mp3`
    const res = await app.inject({
      method: 'POST',
      url: '/api/uploads/complete',
      cookies: { tahti_session: sessionCookie },
      payload: {
        uploadId,
        etag: 'etag789',
        title: 'Opted out track',
        metadata: { isFallback: false },
      },
    })
    expect(res.statusCode).toBe(201)
    const item = await prisma.sound.findUnique({ where: { id: res.json().itemId } })
    expect(item!.isFallback).toBe(false)
  })

  it('does not auto-enroll when fallbackAutoEnroll is off', async () => {
    const channel = await prisma.channel.findUniqueOrThrow({ where: { slug: channelSlug } })
    await prisma.channel.update({
      where: { id: channel.id },
      data: { fallbackAutoEnroll: false },
    })

    const uploadId = `raw/${channelSlug}/no-auto-enroll.mp3`
    const res = await app.inject({
      method: 'POST',
      url: '/api/uploads/complete',
      cookies: { tahti_session: sessionCookie },
      payload: { uploadId, etag: 'etagabc', title: 'Manual only' },
    })
    expect(res.statusCode).toBe(201)
    const item = await prisma.sound.findUnique({ where: { id: res.json().itemId } })
    expect(item!.isFallback).toBe(false)

    await prisma.channel.update({
      where: { id: channel.id },
      data: { fallbackAutoEnroll: true },
    })
  })

  it('skips auto-enroll once the rotation is already at capacity', async () => {
    const channel = await prisma.channel.findUniqueOrThrow({ where: { slug: channelSlug } })
    await prisma.sound.updateMany({
      where: { channelId: channel.id },
      data: { isFallback: false },
    })
    for (let i = 0; i < 5; i++) {
      await prisma.sound.create({
        data: {
          channelId: channel.id,
          title: `Cap filler ${i}`,
          status: 'READY',
          isFallback: true,
        },
      })
    }

    const uploadId = `raw/${channelSlug}/over-cap.mp3`
    const res = await app.inject({
      method: 'POST',
      url: '/api/uploads/complete',
      cookies: { tahti_session: sessionCookie },
      payload: { uploadId, etag: 'etagdef', title: 'Sixth upload' },
    })
    expect(res.statusCode).toBe(201)
    const item = await prisma.sound.findUnique({ where: { id: res.json().itemId } })
    expect(item!.isFallback).toBe(false)
  })

  it('applies upload metadata with sensible defaults', async () => {
    const uploadId = `raw/${channelSlug}/metafile.mp3`
    const res = await app.inject({
      method: 'POST',
      url: '/api/uploads/complete',
      cookies: { tahti_session: sessionCookie },
      payload: {
        uploadId,
        etag: 'etag456',
        title: 'Helsinki Live',
        metadata: {
          genre: 'Techno',
          recordingLocation: 'Helsinki, Finland',
          contentType: 'LIVE',
          bpm: 128,
          musicalKey: 'Am',
          license: 'CC_BY_NC',
        },
      },
    })
    expect(res.statusCode).toBe(201)
    const item = await prisma.sound.findUnique({ where: { id: res.json().itemId } })
    expect(item!.genre).toBe('Techno')
    expect(item!.contentType).toBe('LIVE')
    expect(item!.recordingLocation).toBe('Helsinki, Finland')
    expect(item!.bpm).toBe(128)
    expect(item!.musicalKey).toBe('Am')
    expect(item!.license).toBe('CC_BY_NC')
  })
})
