// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { Job } from 'bullmq'

const { prismaMock, assignPresetCovers, uploadStream, enqueueTranscodeSound, getUserTracks } =
  vi.hoisted(() => ({
    prismaMock: {
      cloudImportJob: { findUnique: vi.fn(), update: vi.fn() },
      sound: { create: vi.fn() },
    },
    assignPresetCovers: vi.fn(),
    uploadStream: vi.fn(),
    enqueueTranscodeSound: vi.fn(),
    getUserTracks: vi.fn(),
  }))

vi.mock('@tahti/db', () => ({
  prisma: prismaMock,
  assignPresetCovers,
  notifyJobOutcome: vi.fn(),
  soundOwnerDefaults: vi.fn(async () => ({})),
}))
vi.mock('../lib/minio.js', () => ({ uploadStream }))
vi.mock('../lib/queue.js', () => ({ enqueueTranscodeSound }))
vi.mock('@tahti/hearthis', async (importOriginal) => ({
  hearthisTrackArtworkUrl: (await importOriginal<typeof import('@tahti/hearthis')>())
    .hearthisTrackArtworkUrl,
  createHearthisClient: () => ({ getUserTracks }),
}))

import { processHearthisImportJob } from './hearthis-import.js'

const job = { data: { cloudImportJobId: 'import-1' } } as unknown as Job

function track(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ht-1',
    title: 'Nightriders vol. 44',
    download_url: 'https://hearthis.at/dl/set.mp3',
    download_filename: 'set.mp3',
    stream_url: 'https://hearthis.app/listen/set',
    ...overrides,
  }
}

describe('processHearthisImportJob artwork', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    vi.clearAllMocks()
    prismaMock.cloudImportJob.findUnique.mockResolvedValue({
      id: 'import-1',
      source: 'HEARTHIS',
      externalFileId: 'ht-1',
      userId: 'user-1',
      fileName: null,
      user: {
        id: 'user-1',
        hearthisUsername: 'yaniho',
        channel: { id: 'channel-1', slug: 'yaniho' },
      },
    })
    prismaMock.sound.create.mockResolvedValue({ id: 'sound-1' })
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      body: new ReadableStream(),
      headers: new Headers({ 'content-type': 'audio/mpeg', 'content-length': '10' }),
    }) as unknown as typeof fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('copies the hearthis.at artwork onto the new sound before presets are assigned', async () => {
    getUserTracks.mockResolvedValue([
      track({
        artwork_url: 'https://img.hearthis.at/set.jpg',
        thumb: 'https://img.hearthis.at/t.jpg',
      }),
    ])

    await processHearthisImportJob(job)

    expect(prismaMock.sound.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ bannerUrl: 'https://img.hearthis.at/set.jpg' }),
      }),
    )
    expect(prismaMock.sound.create.mock.invocationCallOrder[0]).toBeLessThan(
      assignPresetCovers.mock.invocationCallOrder[0]!,
    )
  })

  it('leaves the cover empty for a preset when hearthis.at has no artwork', async () => {
    getUserTracks.mockResolvedValue([track()])

    await processHearthisImportJob(job)

    expect(prismaMock.sound.create.mock.calls[0]![0].data.bannerUrl).toBeNull()
    expect(assignPresetCovers).toHaveBeenCalledWith(prismaMock, 'sound', ['sound-1'])
  })
})
