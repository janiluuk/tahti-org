// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Job } from 'bullmq'

vi.mock('../lib/orchestrator.js', () => ({
  restartChannelLiquidsoap: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../lib/dead-air.js', () => ({
  shutDownDeadAirChannel: vi.fn().mockResolvedValue(undefined),
  shutDownEmptyRotation: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../lib/hls-segment-age.js', () => ({
  hlsSegmentAgeSecFromFs: vi.fn().mockResolvedValue(null),
  hlsSegmentAgeSecFromMinio: vi.fn().mockResolvedValue(null),
}))

const restartTimestamps: number[] = []
vi.mock('redis', () => ({
  createClient: () => ({
    connect: async () => undefined,
    quit: async () => undefined,
    zAdd: async () => {
      restartTimestamps.push(Date.now())
    },
    zRemRangeByScore: async () => undefined,
    expire: async () => undefined,
    zCard: async () => restartTimestamps.length,
    zRangeWithScores: async () =>
      restartTimestamps.length === 0
        ? []
        : [{ value: String(restartTimestamps.at(-1)), score: restartTimestamps.at(-1)! }],
  }),
}))

import { processChannelWatchdogJob } from './channel-watchdog.js'
import { restartChannelLiquidsoap } from '../lib/orchestrator.js'
import { shutDownDeadAirChannel, shutDownEmptyRotation } from '../lib/dead-air.js'
import { hlsSegmentAgeSecFromMinio } from '../lib/hls-segment-age.js'

const mockFindMany = vi.fn()
const mockFindEmptyRotations = vi.fn()

function fakePrisma() {
  return {
    channel: {
      findMany: (args: { where: { NOT?: unknown } }) =>
        args.where.NOT ? mockFindEmptyRotations(args) : mockFindMany(args),
    },
  } as never
}

function liveChannel(
  slug: string,
  opts: { startedAgoMs: number; rotation?: boolean; humanLive?: boolean },
) {
  return {
    id: `ch-${slug}`,
    slug,
    goneLiveAt: opts.humanLive ? new Date(Date.now() - opts.startedAgoMs) : null,
    broadcasts: [{ id: `b-${slug}`, startedAt: new Date(Date.now() - opts.startedAgoMs) }],
    curatedRotationItems: opts.rotation ? [{ id: 'item-1' }] : [],
  }
}

describe('processChannelWatchdogJob', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    restartTimestamps.length = 0
    mockFindEmptyRotations.mockResolvedValue([])
    vi.mocked(hlsSegmentAgeSecFromMinio).mockResolvedValue(null)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  it('restarts a long-running LIVE channel whose HLS segments are missing entirely', async () => {
    mockFindMany.mockResolvedValue([
      liveChannel('tahti-selects', { startedAgoMs: 3 * 24 * 3600_000, rotation: true }),
    ])

    const result = await processChannelWatchdogJob(fakePrisma(), {} as Job)

    expect(result).toEqual({ checked: 1, restarted: 1, skipped: 0, shutDown: 0 })
    expect(restartChannelLiquidsoap).toHaveBeenCalledWith(
      'ch-tahti-selects',
      'tahti-selects',
      'b-tahti-selects',
      'rotation',
    )
  })

  it('gives a just-started broadcast time to write its first segment', async () => {
    mockFindMany.mockResolvedValue([liveChannel('artist-a', { startedAgoMs: 10_000 })])

    const result = await processChannelWatchdogJob(fakePrisma(), {} as Job)

    expect(result).toEqual({ checked: 1, restarted: 0, skipped: 1, shutDown: 0 })
    expect(restartChannelLiquidsoap).not.toHaveBeenCalled()
  })

  it('leaves a channel with fresh segments alone', async () => {
    vi.mocked(hlsSegmentAgeSecFromMinio).mockResolvedValue(3)
    mockFindMany.mockResolvedValue([liveChannel('tahti-radio', { startedAgoMs: 3600_000 })])

    const result = await processChannelWatchdogJob(fakePrisma(), {} as Job)

    expect(result).toEqual({ checked: 1, restarted: 0, skipped: 0, shutDown: 0 })
    expect(restartChannelLiquidsoap).not.toHaveBeenCalled()
  })

  it('restarts a channel with stale segments using the channel template', async () => {
    vi.mocked(hlsSegmentAgeSecFromMinio).mockResolvedValue(300)
    mockFindMany.mockResolvedValue([liveChannel('tahti-radio', { startedAgoMs: 3600_000 })])

    await processChannelWatchdogJob(fakePrisma(), {} as Job)

    expect(restartChannelLiquidsoap).toHaveBeenCalledWith(
      'ch-tahti-radio',
      'tahti-radio',
      'b-tahti-radio',
      'channel',
    )
  })

  it('respects the restart cap for a human live broadcast and never shuts it down', async () => {
    restartTimestamps.push(1, 2)
    mockFindMany.mockResolvedValue([
      liveChannel('artist-a', { startedAgoMs: 3600_000, humanLive: true }),
    ])

    const result = await processChannelWatchdogJob(fakePrisma(), {} as Job)

    expect(result).toEqual({ checked: 1, restarted: 0, skipped: 1, shutDown: 0 })
    expect(restartChannelLiquidsoap).not.toHaveBeenCalled()
    expect(shutDownDeadAirChannel).not.toHaveBeenCalled()
  })

  it('shuts down a replay stream that stays silent past the restart cap', async () => {
    restartTimestamps.push(1, 2)
    vi.mocked(hlsSegmentAgeSecFromMinio).mockResolvedValue(900)
    mockFindMany.mockResolvedValue([liveChannel('artist-a', { startedAgoMs: 3600_000 })])

    const result = await processChannelWatchdogJob(fakePrisma(), {} as Job)

    expect(result).toEqual({ checked: 1, restarted: 0, skipped: 0, shutDown: 1 })
    expect(restartChannelLiquidsoap).not.toHaveBeenCalled()
    expect(shutDownDeadAirChannel).toHaveBeenCalledWith(expect.anything(), {
      id: 'ch-artist-a',
      slug: 'artist-a',
      broadcastId: 'b-artist-a',
      segmentAgeSec: 900,
      restartCount: 3,
    })
  })

  it('keeps restarting always-on Tahti Radio after the artist restart cap', async () => {
    // Two prior restarts would hard-cap an artist channel; Radio must continue.
    restartTimestamps.push(Date.now() - 180_000, Date.now() - 120_000)
    mockFindMany.mockResolvedValue([liveChannel('tahti-radio', { startedAgoMs: 3600_000 })])

    const result = await processChannelWatchdogJob(fakePrisma(), {} as Job)

    expect(result).toEqual({ checked: 1, restarted: 1, skipped: 0, shutDown: 0 })
    expect(restartChannelLiquidsoap).toHaveBeenCalledWith(
      'ch-tahti-radio',
      'tahti-radio',
      'b-tahti-radio',
      'channel',
    )
  })

  it('stops a rotation that has nothing public left to play', async () => {
    mockFindEmptyRotations.mockResolvedValue([
      { id: 'ch-empty', slug: 'empty', broadcasts: [{ id: 'b-empty' }] },
    ])
    mockFindMany.mockResolvedValue([])

    const result = await processChannelWatchdogJob(fakePrisma(), {} as Job)

    expect(result).toEqual({ checked: 0, restarted: 0, skipped: 0, shutDown: 1 })
    expect(shutDownEmptyRotation).toHaveBeenCalledWith(expect.anything(), {
      id: 'ch-empty',
      slug: 'empty',
      broadcastId: 'b-empty',
    })
    const emptyQuery = mockFindEmptyRotations.mock.calls[0]![0] as {
      where: { goneLiveAt: null; slug: { notIn: string[] } }
    }
    expect(emptyQuery.where.goneLiveAt).toBeNull()
    expect(emptyQuery.where.slug.notIn).toEqual(
      expect.arrayContaining(['tahti-radio', 'tahti-selects']),
    )
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { state: 'LIVE', id: { notIn: ['ch-empty'] } } }),
    )
  })
})
