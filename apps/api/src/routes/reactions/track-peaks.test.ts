// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '@tahti/db'
import { downsamplePeaks } from '@tahti/shared'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createReadySound,
  createTestArtist,
} from '../../test/helpers.js'

const PREFIX = 'track-peaks-batch-'

describe('GET /api/v1/tracks/peaks', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let publicId: string
  let flatId: string
  let privateId: string
  let pendingId: string
  const wave = Array.from({ length: 600 }, (_, i) => (i % 10) / 10)

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: 'peaks-batch-artist',
    })
    const channelId = artist.channel!.id
    const make = async (title: string, data: Record<string, unknown>) => {
      const sound = await createReadySound(prisma, channelId, title)
      await prisma.sound.update({ where: { id: sound.id }, data })
      return sound.id
    }
    publicId = await make('Public', { isPublic: true, peaks: wave })
    flatId = await make('No wave', { isPublic: true, peaks: [] })
    privateId = await make('Private', { isPublic: false, peaks: wave })
    pendingId = await make('Pending', { isPublic: true, peaks: wave, status: 'PROCESSING' })
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  const get = (query: string) => app.inject({ method: 'GET', url: `/api/v1/tracks/peaks?${query}` })

  it('returns downsampled waveforms for public READY tracks only', async () => {
    const res = await get(`ids=${[publicId, flatId, privateId, pendingId, 'nope'].join(',')}`)
    expect(res.statusCode).toBe(200)
    expect(res.headers['cache-control']).toBe('public, max-age=300')
    const { peaks } = res.json() as { peaks: Record<string, number[]> }
    expect(Object.keys(peaks)).toEqual([publicId])
    expect(peaks[publicId]).toHaveLength(200)
    expect(Math.max(...peaks[publicId]!)).toBeCloseTo(0.9)
  })

  it('honours buckets and rejects bad input', async () => {
    const res = await get(`ids=${publicId}&buckets=50`)
    expect((res.json() as { peaks: Record<string, number[]> }).peaks[publicId]).toHaveLength(50)
    expect((await get('ids=')).statusCode).toBe(400)
    expect((await get(`ids=${publicId}&buckets=5`)).statusCode).toBe(400)
    const tooMany = Array.from({ length: 61 }, (_, i) => `id${i}`).join(',')
    expect((await get(`ids=${tooMany}`)).statusCode).toBe(400)
  })
})

describe('downsamplePeaks', () => {
  it('max-pools to the bucket count and keeps short waveforms', () => {
    expect(downsamplePeaks([0.1, 0.9, 0.2, 0.4], 2)).toEqual([0.9, 0.4])
    expect(downsamplePeaks([0.1, 0.2], 10)).toEqual([0.1, 0.2])
    expect(downsamplePeaks([-0.5, 0.1, 0.3], 1)).toEqual([0.5])
  })
})
