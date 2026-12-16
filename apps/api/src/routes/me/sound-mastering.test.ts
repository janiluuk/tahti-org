// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createReadySound,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const queue = vi.hoisted(() => ({
  enqueueMasterSound: vi.fn().mockResolvedValue(undefined),
  enqueueVersionTranscode: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../../lib/queue.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/queue.js')>()),
  ...queue,
}))

vi.mock('../../lib/minio.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/minio.js')>()),
  presignedPutUrl: vi.fn().mockResolvedValue('https://minio.test/put'),
  presignedGetUrl: vi.fn().mockResolvedValue('https://minio.test/get'),
  objectExists: vi.fn().mockResolvedValue(true),
}))

const PREFIX = 'mastering-route-'

describe('sound mastering routes', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let cookie: string
  let otherCookie: string
  let soundId: string
  let slug: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: 'mastering-route-artist',
      tier: 'ARTIST',
      isMember: true,
      memberNumber: 98141,
    })
    const other = await createTestArtist(prisma, {
      email: `${PREFIX}other@example.com`,
      username: 'mastering-route-other',
      tier: 'ARTIST',
      isMember: true,
      memberNumber: 98142,
    })
    cookie = await sessionCookieFor(prisma, artist.id)
    otherCookie = await sessionCookieFor(prisma, other.id)
    slug = artist.channel!.slug
    soundId = (await createReadySound(prisma, artist.channel!.id, 'To master')).id
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('uploads a reference, masters to a preview, then saves it as a version once', async () => {
    const empty = await app.inject({
      method: 'GET',
      url: `/api/me/sound/${soundId}/mastering`,
      headers: { cookie },
    })
    expect(empty.json()).toEqual({ job: null })

    const upload = await app.inject({
      method: 'POST',
      url: `/api/me/sound/${soundId}/mastering/reference`,
      headers: { cookie },
      payload: { filename: 'Ref Song.FLAC', contentType: 'audio/flac', sizeBytes: 1000 },
    })
    expect(upload.statusCode).toBe(200)
    const { key } = upload.json() as { key: string }
    expect(key).toMatch(new RegExp(`^mastering-ref/${slug}/${soundId}/[0-9a-f-]+\\.flac$`))

    const foreign = await app.inject({
      method: 'POST',
      url: `/api/me/sound/${soundId}/mastering`,
      headers: { cookie },
      payload: { referenceKey: `mastering-ref/${slug}/other/x.flac` },
    })
    expect(foreign.statusCode).toBe(400)

    const start = await app.inject({
      method: 'POST',
      url: `/api/me/sound/${soundId}/mastering`,
      headers: { cookie },
      payload: { referenceKey: key, referenceName: 'Ref Song' },
    })
    expect(start.statusCode).toBe(202)
    const { jobId } = start.json() as { jobId: string }
    expect(queue.enqueueMasterSound).toHaveBeenCalledWith(
      expect.objectContaining({ masteringJobId: jobId, soundId, referenceKey: key }),
    )

    const again = await app.inject({
      method: 'POST',
      url: `/api/me/sound/${soundId}/mastering`,
      headers: { cookie },
      payload: { referenceKey: key },
    })
    expect(again.statusCode).toBe(409)

    const early = await app.inject({
      method: 'POST',
      url: `/api/me/sound/${soundId}/mastering/${jobId}/save`,
      headers: { cookie },
    })
    expect(early.statusCode).toBe(409)

    await prisma.soundMasteringJob.update({
      where: { id: jobId },
      data: {
        status: 'READY',
        outputKey: `raw/${slug}/mastered-${jobId}.wav`,
        peaks: [10, 240, 255],
        expiresAt: new Date(Date.now() + 60_000),
      },
    })
    const status = await app.inject({
      method: 'GET',
      url: `/api/me/sound/${soundId}/mastering`,
      headers: { cookie },
    })
    expect(status.json()).toMatchObject({
      job: {
        id: jobId,
        status: 'READY',
        previewUrl: 'https://minio.test/get',
        peaks: [10, 240, 255],
        versionId: null,
      },
    })

    const notMine = await app.inject({
      method: 'POST',
      url: `/api/me/sound/${soundId}/mastering/${jobId}/save`,
      headers: { cookie: otherCookie },
    })
    expect(notMine.statusCode).toBe(404)

    const saved = await app.inject({
      method: 'POST',
      url: `/api/me/sound/${soundId}/mastering/${jobId}/save`,
      headers: { cookie },
    })
    expect(saved.statusCode).toBe(201)
    const { versionId } = saved.json() as { versionId: string }
    const version = await prisma.soundVersion.findUnique({ where: { id: versionId } })
    expect(version).toMatchObject({
      versionLabel: 'Mastered to Ref Song',
      rawKey: `raw/${slug}/mastered-${jobId}.wav`,
      isActive: false,
    })
    expect(queue.enqueueVersionTranscode).toHaveBeenCalledWith(versionId)
    const job = await prisma.soundMasteringJob.findUnique({ where: { id: jobId } })
    expect(job).toMatchObject({ versionId, expiresAt: null })

    const twice = await app.inject({
      method: 'POST',
      url: `/api/me/sound/${soundId}/mastering/${jobId}/save`,
      headers: { cookie },
    })
    expect(twice.statusCode).toBe(409)
  })
})
