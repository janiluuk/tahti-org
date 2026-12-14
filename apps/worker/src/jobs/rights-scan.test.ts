// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Job } from 'bullmq'

const { prismaMock, notifyJobOutcome, fingerprintAndIdentify, announceNewPublicTrack } = vi.hoisted(
  () => ({
    notifyJobOutcome: vi.fn(),
    announceNewPublicTrack: vi.fn(),
    fingerprintAndIdentify: vi.fn(),
    prismaMock: {
      sound: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
      rightsCheck: { create: vi.fn() },
    },
  }),
)

vi.mock('node:fs/promises', () => ({ mkdtemp: vi.fn().mockResolvedValue('/tmp/r'), rm: vi.fn() }))
vi.mock('@tahti/db', () => ({
  prisma: prismaMock,
  notifyJobOutcome,
  Prisma: { JsonNull: 'JsonNull' },
}))
vi.mock('../lib/source-cache.js', () => ({ downloadSourceCached: vi.fn() }))
vi.mock('../lib/track-fingerprint.js', () => ({ fingerprintAndIdentify }))
vi.mock('../lib/rights-acrcloud.js', () => ({ identifyWithAcrcloud: vi.fn() }))
vi.mock('../lib/new-track-announcement.js', () => ({ announceNewPublicTrack }))
vi.mock('./transcode.js', () => ({
  ffprobeEmbeddedTags: vi.fn().mockResolvedValue({}),
  uploadReadyNotice: (item: { id: string; title: string }) => ({
    userId: 'u1',
    outcome: 'done',
    title: `"${item.title}" is ready`,
    url: `/studio/sounds/${item.id}`,
  }),
}))

import { processRightsScanJob } from './rights-scan.js'

const sound = {
  id: 's1',
  title: 'Burning',
  contentType: 'TRACK',
  rawKey: 'raw/x/s1.wav',
  durationSec: 240,
  isPublic: true,
  channel: { userId: 'u1' },
}

function job(data: Record<string, unknown>, attemptsMade = 0) {
  return { data, attemptsMade, opts: { attempts: 3 } } as unknown as Job
}

beforeEach(() => {
  vi.clearAllMocks()
  prismaMock.sound.findUnique.mockImplementation(
    ({ select }: { select: Record<string, unknown> }) =>
      'rightsState' in select && Object.keys(select).length === 1
        ? Promise.resolve({ rightsState: 'CHECKING' })
        : Promise.resolve(sound),
  )
  prismaMock.sound.updateMany.mockResolvedValue({ count: 1 })
})

describe('processRightsScanJob', () => {
  it('holds a track that matches someone else and tells the artist', async () => {
    fingerprintAndIdentify.mockResolvedValue({
      fingerprint: 'fp',
      checked: true,
      match: { acoustidId: 'a', score: 0.97, title: 'Burning', artist: 'Wata Igarashi' },
    })
    await processRightsScanJob(job({ subjectType: 'SOUND', subjectId: 's1' }))
    expect(prismaMock.rightsCheck.create.mock.calls[0]![0].data).toMatchObject({
      outcome: 'MATCH',
      blocking: true,
      soundId: 's1',
    })
    expect(prismaMock.sound.update).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: { rightsState: 'HELD' },
    })
    expect(prismaMock.sound.updateMany).not.toHaveBeenCalled()
    expect(notifyJobOutcome.mock.calls[0]![1]).toMatchObject({
      title: '"Burning" was not released',
      fi: { title: 'Kappaletta "Burning" ei julkaistu' },
    })
    expect(announceNewPublicTrack).not.toHaveBeenCalled()
  })

  it('releases a clean track with its ready notice', async () => {
    fingerprintAndIdentify.mockResolvedValue({ fingerprint: 'fp', checked: true, match: null })
    await processRightsScanJob(job({ subjectType: 'SOUND', subjectId: 's1' }))
    expect(prismaMock.sound.updateMany).toHaveBeenCalledWith({
      where: { id: 's1', rightsState: { in: ['CHECKING', 'HELD'] } },
      data: { status: 'READY', rightsState: 'CLEAR' },
    })
    expect(announceNewPublicTrack).toHaveBeenCalledWith(prismaMock, 's1')
    expect(notifyJobOutcome.mock.calls[0]![1]).toMatchObject({ title: '"Burning" is ready' })
  })

  it('keeps the track held when the lookup fails, retrying first', async () => {
    fingerprintAndIdentify.mockResolvedValue({ fingerprint: null, checked: false, match: null })
    await expect(
      processRightsScanJob(job({ subjectType: 'SOUND', subjectId: 's1' })),
    ).rejects.toThrow()
    expect(prismaMock.rightsCheck.create).not.toHaveBeenCalled()

    await processRightsScanJob(job({ subjectType: 'SOUND', subjectId: 's1' }, 2))
    expect(prismaMock.rightsCheck.create.mock.calls[0]![0].data).toMatchObject({ outcome: 'ERROR' })
    expect(prismaMock.sound.updateMany).not.toHaveBeenCalled()
    expect(prismaMock.sound.update).not.toHaveBeenCalled()
  })

  it('releases a held track the board cleared', async () => {
    await processRightsScanJob(job({ subjectType: 'SOUND', subjectId: 's1', release: true }))
    expect(prismaMock.sound.updateMany).toHaveBeenCalledWith({
      where: { id: 's1', rightsState: { in: ['CHECKING', 'HELD'] } },
      data: { status: 'READY', rightsState: 'CLEARED' },
    })
    expect(fingerprintAndIdentify).not.toHaveBeenCalled()
  })
})
