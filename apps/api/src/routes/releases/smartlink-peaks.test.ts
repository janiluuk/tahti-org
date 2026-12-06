// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { buildApp } from '../../server.js'
import { prisma } from '@tahti/db'
import {
  cleanupUsersByEmailPrefix,
  createPublishedReleaseWithTrack,
  createTestArtist,
} from '../../test/helpers.js'

vi.mock('../../lib/minio.js', () => ({
  presignedPutUrl: vi.fn().mockResolvedValue('https://minio.test/presigned'),
  presignedGetUrl: vi.fn().mockResolvedValue('https://minio.test/get'),
  s3: {},
}))

const PREFIX = 'smartlink-peaks-'

describe('release page waveforms', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  const slug = `${PREFIX}album`
  const peaks = [0, 64, 255, 128, 32]

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: `${PREFIX}artist`,
      tier: 'ARTIST',
    })
    const release = await createPublishedReleaseWithTrack(prisma, artist.id, {
      smartLinkSlug: slug,
    })
    await prisma.releaseTrack.update({
      where: { id: release.tracks[0]!.id },
      data: { peaks },
    })
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it("sends a release track's own peaks when it has no linked Sound", async () => {
    const res = await app.inject({ method: 'GET', url: `/api/v1/r/${slug}` })
    expect(res.statusCode).toBe(200)
    const track = res.json().release.tracks[0]
    expect(track.soundId).toBeNull()
    expect(track.peaks).toEqual(peaks)
  })
})
