// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Job } from 'bullmq'
import { prisma } from '@tahti/db'
import { processMasteringPreviewRetentionJob, processMasterSoundJob } from './master-sound.js'

const PREFIX = `msj${Date.now()}`
let userId: string
let soundId: string

beforeAll(async () => {
  const user = await prisma.user.create({
    data: {
      email: `${PREFIX}@example.com`,
      username: PREFIX,
      displayName: 'Artist',
      passwordHash: 'x',
    },
  })
  userId = user.id
  const channel = await prisma.channel.create({
    data: {
      userId,
      slug: PREFIX,
      liveSourceMount: `${PREFIX}-mount`,
      liveSourcePass: 'x',
      liveSourcePassHash: 'x',
      rtmpStreamKey: `${PREFIX}-key`,
      rtmpStreamKeyHash: `${PREFIX}-keyhash`,
    },
  })
  soundId = (
    await prisma.sound.create({
      data: {
        channelId: channel.id,
        title: 'Song',
        rawKey: 'raw/song.wav',
        mp3Key: 'mp3/song.mp3',
        status: 'READY',
      },
    })
  ).id
})

afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: userId } })
  await prisma.$disconnect()
})

function jobFor(masteringJobId: string, attemptsMade = 0) {
  return {
    data: {
      masteringJobId,
      soundId,
      channelSlug: PREFIX,
      sourceKey: 'raw/song.wav',
      referenceKey: `mastering-ref/${PREFIX}/${soundId}/ref.flac`,
    },
    opts: { attempts: 2 },
    attemptsMade,
    updateProgress: async () => {},
  } as unknown as Job
}

async function newJob() {
  return prisma.soundMasteringJob.create({
    data: {
      soundId,
      requestedById: userId,
      referenceKey: `mastering-ref/${PREFIX}/${soundId}/ref.flac`,
    },
  })
}

describe('processMasterSoundJob', () => {
  it('stores the mastered preview, keeps it a week and drops the reference', async () => {
    const row = await newJob()
    const calls: string[] = []
    await processMasterSoundJob(jobFor(row.id), {
      download: async (key) => {
        calls.push(`download:${key}`)
      },
      master: async (target, reference) => {
        calls.push(`master:${target.name}+${reference.name}`)
        return Buffer.from('RIFFwav')
      },
      upload: async (key, _path, type) => {
        calls.push(`upload:${key}:${type}`)
      },
      removeReference: async (key) => {
        calls.push(`remove:${key}`)
      },
      peaks: async () => [12, 200, 255],
    })
    expect(calls).toEqual([
      'download:raw/song.wav',
      `download:mastering-ref/${PREFIX}/${soundId}/ref.flac`,
      'master:target.wav+reference.flac',
      `upload:raw/${PREFIX}/mastered-${row.id}.wav:audio/wav`,
      `remove:mastering-ref/${PREFIX}/${soundId}/ref.flac`,
    ])
    const after = await prisma.soundMasteringJob.findUnique({ where: { id: row.id } })
    expect(after?.status).toBe('READY')
    expect(after?.outputKey).toBe(`raw/${PREFIX}/mastered-${row.id}.wav`)
    expect(after?.peaks).toEqual([12, 200, 255])
    expect(after!.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 6 * 24 * 60 * 60 * 1000)
  })

  it('records why mastering failed and keeps the reference for the retry', async () => {
    const row = await newJob()
    const removed: string[] = []
    await expect(
      processMasterSoundJob(jobFor(row.id), {
        download: async () => {},
        master: async () => {
          throw new Error('Mastering failed (422): The track is mono')
        },
        removeReference: async (key) => {
          removed.push(key)
        },
      }),
    ).rejects.toThrow('mono')
    const after = await prisma.soundMasteringJob.findUnique({ where: { id: row.id } })
    expect(after).toMatchObject({ status: 'ERROR', errorMessage: expect.stringContaining('mono') })
    expect(removed).toEqual([])
  })
})

describe('processMasteringPreviewRetentionJob', () => {
  it('deletes expired previews nobody saved and keeps saved ones', async () => {
    const expired = await newJob()
    const saved = await newJob()
    const past = new Date(Date.now() - 1000)
    await prisma.soundMasteringJob.update({
      where: { id: expired.id },
      data: { status: 'READY', outputKey: 'raw/x/expired.wav', expiresAt: past },
    })
    await prisma.soundMasteringJob.update({
      where: { id: saved.id },
      data: { status: 'READY', outputKey: 'raw/x/saved.wav', expiresAt: past, versionId: 'v1' },
    })
    const removed: string[] = []
    const result = await processMasteringPreviewRetentionJob(new Date(), async (key) => {
      removed.push(key)
    })
    expect(result.removed).toBeGreaterThanOrEqual(1)
    expect(removed).toContain('raw/x/expired.wav')
    expect(removed).not.toContain('raw/x/saved.wav')
    expect(await prisma.soundMasteringJob.findUnique({ where: { id: expired.id } })).toBeNull()
    expect(await prisma.soundMasteringJob.findUnique({ where: { id: saved.id } })).not.toBeNull()
  })
})
