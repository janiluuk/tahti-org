// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { prisma } from '@tahti/db'
import type { AiDjChatMessage } from '@tahti/shared'
import { processAiDjGenerateJob, processAiDjQueueJob, processAiDjRenderJob } from './ai-dj.js'

const PREFIX = `aidj${Date.now()}`
const NOW = new Date('2031-03-02T12:00:00Z')

let stationId: string
let artistChannelId: string
let optedOutChannelId: string
let trackId: string
let optedOutTrackId: string
const userIds: string[] = []

async function makeChannel(name: string, opts: { bio?: string; optOut?: boolean } = {}) {
  const user = await prisma.user.create({
    data: {
      email: `${PREFIX}-${name}@example.com`,
      username: `${PREFIX}-${name}`,
      displayName: name,
      bio: opts.bio ?? null,
      passwordHash: 'x',
    },
  })
  userIds.push(user.id)
  const channel = await prisma.channel.create({
    data: {
      userId: user.id,
      slug: `${PREFIX}-${name}`,
      liveSourceMount: `${PREFIX}-${name}-mount`,
      liveSourcePass: 'x',
      liveSourcePassHash: 'x',
      rtmpStreamKey: `${PREFIX}-${name}-key`,
      rtmpStreamKeyHash: 'x',
      aiDjOptOut: opts.optOut ?? false,
    },
  })
  return { user, channel }
}

/** A fake LocalAI: scripts per prompt, an always-clean fact check. */
function fakeAi(script: (messages: AiDjChatMessage[]) => string) {
  const prompts: AiDjChatMessage[][] = []
  return {
    prompts,
    ai: {
      configured: true,
      chat: async (messages: AiDjChatMessage[]) => {
        prompts.push(messages)
        if (messages[0]!.content.startsWith('You check radio scripts')) {
          return '{"unsupported": []}'
        }
        if (messages[0]!.content.startsWith('Is this listing a music event')) {
          return '{"music": false}'
        }
        return JSON.stringify({ text: script(messages) })
      },
      speech: async () => Buffer.alloc(4000),
    },
  }
}

beforeAll(async () => {
  const station = await makeChannel('station')
  stationId = station.channel.id
  const artist = await makeChannel('artist')
  artistChannelId = artist.channel.id
  const hidden = await makeChannel('hidden', { optOut: true })
  optedOutChannelId = hidden.channel.id
  const track = await prisma.sound.create({
    data: {
      channelId: artistChannelId,
      title: 'artist - Mute8 LP - 07 - Atmos',
      artistName: 'artist',
      rawKey: 'raw/a.wav',
      mp3Key: 'mp3/a.mp3',
      status: 'READY',
    },
  })
  trackId = track.id
  const hiddenTrack = await prisma.sound.create({
    data: {
      channelId: optedOutChannelId,
      title: 'Quiet',
      rawKey: 'raw/b.wav',
      mp3Key: 'mp3/b.mp3',
      status: 'READY',
    },
  })
  optedOutTrackId = hiddenTrack.id
  await prisma.curatedRotationItem.createMany({
    data: [
      { channelId: stationId, soundId: trackId, position: 0, addedById: station.user.id },
      { channelId: stationId, soundId: optedOutTrackId, position: 1, addedById: station.user.id },
    ],
  })
})

beforeEach(async () => {
  await prisma.aiDjSegment.deleteMany({ where: { channelId: stationId } })
  await prisma.songRequest.deleteMany({ where: { channelId: stationId } })
  await prisma.aiDjSettings.upsert({
    where: { id: 'global' },
    create: {
      id: 'global',
      enabled: true,
      stationSlugs: [`${PREFIX}-station`],
      requireReview: true,
    },
    update: {
      enabled: true,
      stationSlugs: [`${PREFIX}-station`],
      languages: ['en'],
      requireReview: true,
    },
  })
})

afterAll(async () => {
  await prisma.aiDjSegment.deleteMany({ where: { channelId: stationId } })
  await prisma.songRequest.deleteMany({ where: { channelId: stationId } })
  await prisma.aiDjSettings.deleteMany({ where: { id: 'global' } })
  await prisma.user.deleteMany({ where: { id: { in: userIds } } })
  await prisma.$disconnect()
})

describe('AI DJ generate', () => {
  it('does nothing while the off switch is off', async () => {
    await prisma.aiDjSettings.update({ where: { id: 'global' }, data: { enabled: false } })
    const { ai } = fakeAi(() => 'Hello')
    expect(await processAiDjGenerateJob(prisma, { ai, now: () => NOW })).toEqual({ skipped: 'off' })
  })

  it('writes a station ID and a cleaned-up track intro for review, skipping opted-out artists', async () => {
    const { ai, prompts } = fakeAi((messages) =>
      messages[1]!.content.includes('"title":"Atmos"')
        ? `Next up, Atmos by artist. Find more at tahti dot live slash u slash ${PREFIX}-artist.`
        : 'This is station, listener-supported and ad-free. Join at tahti dot live slash join.',
    )
    const summary = await processAiDjGenerateJob(prisma, { ai, now: () => NOW })
    const failedSegs = await prisma.aiDjSegment.findMany({
      where: { channelId: stationId, status: 'FAILED' },
    })
    expect(failedSegs.map((s) => [s.kind, s.rejectReason])).toEqual([])
    expect(summary).toMatchObject({ failed: 0 })

    const segments = await prisma.aiDjSegment.findMany({ where: { channelId: stationId } })
    const byKind = Object.fromEntries(segments.map((s) => [s.kind, s]))
    expect(byKind.STATION_ID?.status).toBe('PENDING_REVIEW')
    expect(byKind.TRACK_INTRO?.targetSoundId).toBe(trackId)
    expect(byKind.TRACK_INTRO?.status).toBe('PENDING_REVIEW')
    expect(segments.some((s) => s.targetSoundId === optedOutTrackId)).toBe(false)
    expect(prompts.some((p) => p[1]!.content.includes('Mute8'))).toBe(false)
  })

  it('fails a segment that invents a Tahti link', async () => {
    const { ai } = fakeAi(() => 'Hear it all at tahti dot live slash releases.')
    await processAiDjGenerateJob(prisma, { ai, now: () => NOW })
    const intro = await prisma.aiDjSegment.findFirst({
      where: { channelId: stationId, kind: 'TRACK_INTRO' },
    })
    expect(intro?.status).toBe('FAILED')
    expect(intro?.rejectReason).toContain('releases')
  })

  it('turns a pending song request into a shoutout before that track', async () => {
    const request = await prisma.songRequest.create({
      data: { channelId: stationId, soundId: trackId, requesterName: 'Mira' },
    })
    const { ai } = fakeAi(() => 'Mira asked for this one: Atmos by artist.')
    await processAiDjGenerateJob(prisma, { ai, now: () => NOW })
    const shoutout = await prisma.aiDjSegment.findFirst({
      where: { channelId: stationId, kind: 'REQUEST' },
    })
    expect(shoutout?.targetSoundId).toBe(trackId)
    expect(shoutout?.requestId).toBe(request.id)
    expect((await prisma.songRequest.findUnique({ where: { id: request.id } }))?.status).toBe(
      'SCHEDULED',
    )
  })
})

describe('AI DJ render', () => {
  it('voices approved segments and stores the clip', async () => {
    const segment = await prisma.aiDjSegment.create({
      data: {
        channelId: stationId,
        kind: 'STATION_ID',
        text: 'This is the station.',
        facts: {},
        status: 'APPROVED',
        expiresAt: new Date(NOW.getTime() + 60_000),
      },
    })
    const uploads: string[] = []
    const { ai } = fakeAi(() => '')
    const summary = await processAiDjRenderJob(prisma, {
      ai,
      now: () => NOW,
      encode: async () => ({ mp3: Buffer.from('mp3'), durationSec: 4 }),
      upload: async (key) => {
        uploads.push(key)
      },
    })
    expect(summary).toEqual({ rendered: 1, failed: 0 })
    const after = await prisma.aiDjSegment.findUnique({ where: { id: segment.id } })
    expect(after).toMatchObject({ renderStatus: 'READY', durationSec: 4 })
    expect(uploads).toEqual([`ai-dj/${stationId}/${segment.id}.mp3`])
  })
})

describe('AI DJ request queue', () => {
  async function readyShoutout(soundId: string) {
    const request = await prisma.songRequest.create({
      data: { channelId: stationId, soundId, requesterName: 'Mira', status: 'SCHEDULED' },
    })
    const segment = await prisma.aiDjSegment.create({
      data: {
        channelId: stationId,
        kind: 'REQUEST',
        text: 'Mira asked for this one.',
        facts: {},
        status: 'APPROVED',
        renderStatus: 'READY',
        audioKey: `ai-dj/${stationId}/shout.mp3`,
        targetSoundId: soundId,
        requestId: request.id,
        expiresAt: new Date(NOW.getTime() + 60_000),
      },
    })
    return { request, segment }
  }

  const presign = async (key: string) => `https://cdn.test/${key}`

  it('plays a voiced request next: the shoutout, then the track', async () => {
    const { request, segment } = await readyShoutout(trackId)
    const pushed: string[] = []
    const summary = await processAiDjQueueJob(prisma, {
      now: () => NOW,
      presign,
      push: async (channelId, url) => {
        expect(channelId).toBe(stationId)
        pushed.push(url)
        return true
      },
    })
    expect(summary).toEqual({ queued: 1, declined: 0, offline: 0 })
    expect(pushed).toEqual([
      `s3get:https://cdn.test/ai-dj/${stationId}/shout.mp3`,
      's3get:https://cdn.test/mp3/a.mp3',
    ])
    expect((await prisma.songRequest.findUnique({ where: { id: request.id } }))?.status).toBe(
      'PLAYED',
    )
    expect(
      (await prisma.aiDjSegment.findUnique({ where: { id: segment.id } }))?.expiresAt.getTime(),
    ).toBe(NOW.getTime())
  })

  it('leaves the request for the rotation while the station is not running', async () => {
    const { request } = await readyShoutout(trackId)
    const summary = await processAiDjQueueJob(prisma, {
      now: () => NOW,
      presign,
      push: async () => false,
    })
    expect(summary).toEqual({ queued: 0, declined: 0, offline: 1 })
    expect((await prisma.songRequest.findUnique({ where: { id: request.id } }))?.status).toBe(
      'SCHEDULED',
    )
  })

  it('declines a request whose artist has opted out since', async () => {
    const { request } = await readyShoutout(optedOutTrackId)
    const pushed: string[] = []
    const summary = await processAiDjQueueJob(prisma, {
      now: () => NOW,
      presign,
      push: async (_channelId, url) => {
        pushed.push(url)
        return true
      },
    })
    expect(summary).toEqual({ queued: 0, declined: 1, offline: 0 })
    expect(pushed).toEqual([])
    expect((await prisma.songRequest.findUnique({ where: { id: request.id } }))?.status).toBe(
      'DECLINED',
    )
  })
})
