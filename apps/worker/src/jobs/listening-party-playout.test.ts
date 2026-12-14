// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { activeListeningPartyPlayout, prisma } from '@tahti/db'
import { processListeningPartyPlayoutJob } from './listening-party-playout.js'

const PREFIX = `lpp${Date.now()}`
const START = new Date('2031-04-01T18:00:00Z')
const at = (sec: number) => new Date(START.getTime() + sec * 1000)

let userId: string
let channelId: string
let releaseId: string
let soundIds: string[] = []

beforeAll(async () => {
  const user = await prisma.user.create({
    data: {
      email: `${PREFIX}@example.com`,
      username: PREFIX,
      displayName: 'Host',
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
  channelId = channel.id
  soundIds = []
  for (const name of ['one', 'two']) {
    const sound = await prisma.sound.create({
      data: {
        channelId,
        title: name,
        rawKey: `raw/${PREFIX}-${name}.wav`,
        mp3Key: `mp3/${PREFIX}-${name}.mp3`,
        status: 'READY',
      },
    })
    soundIds.push(sound.id)
  }
  const release = await prisma.release.create({
    data: {
      userId,
      title: 'Party LP',
      type: 'ALBUM',
      releaseDate: new Date('2031-01-01'),
      smartLinkSlug: PREFIX,
      state: 'PUBLISHED',
      publishedAt: new Date('2031-01-01'),
      tracks: {
        create: [
          { position: 1, title: 'One', status: 'READY', soundId: soundIds[0], durationSec: 120 },
          { position: 2, title: 'Two', status: 'READY', soundId: soundIds[1], durationSec: 180 },
        ],
      },
    },
  })
  releaseId = release.id
})

beforeEach(async () => {
  await prisma.listeningParty.deleteMany({ where: { channelId } })
})

afterAll(async () => {
  await prisma.listeningParty.deleteMany({ where: { channelId } })
  await prisma.release.deleteMany({ where: { id: releaseId } })
  await prisma.user.deleteMany({ where: { id: userId } })
  await prisma.$disconnect()
})

function party() {
  return prisma.listeningParty.create({
    data: { releaseId, channelId, hostUserId: userId, startAt: START },
  })
}

describe('activeListeningPartyPlayout', () => {
  it('airs the release in track order while the party is on', async () => {
    const { id } = await party()
    expect(await activeListeningPartyPlayout(prisma, channelId, at(-1))).toBeNull()
    expect(await activeListeningPartyPlayout(prisma, channelId, at(150))).toEqual({
      partyId: id,
      startAt: START,
      endAt: at(300),
      rows: [
        { id: soundIds[0], title: 'One', playbackKey: `mp3/${PREFIX}-one.mp3`, durationSec: 120 },
        { id: soundIds[1], title: 'Two', playbackKey: `mp3/${PREFIX}-two.mp3`, durationSec: 180 },
      ],
    })
    expect(await activeListeningPartyPlayout(prisma, channelId, at(300))).toBeNull()
  })

  it('leaves the stream alone when a track has no ready file', async () => {
    await party()
    await prisma.sound.update({ where: { id: soundIds[1] }, data: { status: 'PROCESSING' } })
    try {
      expect(await activeListeningPartyPlayout(prisma, channelId, at(10))).toBeNull()
    } finally {
      await prisma.sound.update({ where: { id: soundIds[1] }, data: { status: 'READY' } })
    }
  })
})

describe('processListeningPartyPlayoutJob', () => {
  it('switches the stream to the party once at the start and back once at the end', async () => {
    const { id } = await party()
    const calls: string[] = []
    const deps = (now: Date) => ({
      now,
      refreshCache: async (channel: string) => {
        calls.push(`cache:${channel === channelId}`)
      },
      reload: async (channel: string) => {
        calls.push(`reload:${channel === channelId}`)
        return true
      },
    })
    expect(await processListeningPartyPlayoutJob(prisma, deps(at(-5)))).toEqual({
      started: 0,
      ended: 0,
    })
    expect(await processListeningPartyPlayoutJob(prisma, deps(at(5)))).toEqual({
      started: 1,
      ended: 0,
    })
    expect(await processListeningPartyPlayoutJob(prisma, deps(at(20)))).toEqual({
      started: 0,
      ended: 0,
    })
    expect(await processListeningPartyPlayoutJob(prisma, deps(at(301)))).toEqual({
      started: 0,
      ended: 1,
    })
    expect(await processListeningPartyPlayoutJob(prisma, deps(at(320)))).toEqual({
      started: 0,
      ended: 0,
    })
    expect(calls).toEqual(['cache:true', 'reload:true', 'cache:true', 'reload:true'])
    const row = await prisma.listeningParty.findUnique({ where: { id } })
    expect(row?.playoutStartedAt).toEqual(at(5))
    expect(row?.playoutEndedAt).toEqual(at(301))
  })

  it('never touches the stream for a party it cannot air', async () => {
    await party()
    await prisma.sound.update({ where: { id: soundIds[0] }, data: { status: 'PROCESSING' } })
    const calls: string[] = []
    try {
      const deps = (now: Date) => ({
        now,
        refreshCache: async () => {
          calls.push('cache')
        },
        reload: async () => {
          calls.push('reload')
          return true
        },
      })
      await processListeningPartyPlayoutJob(prisma, deps(at(5)))
      await processListeningPartyPlayoutJob(prisma, deps(at(301)))
    } finally {
      await prisma.sound.update({ where: { id: soundIds[0] }, data: { status: 'READY' } })
    }
    expect(calls).toEqual([])
  })
})
