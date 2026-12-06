// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it, vi } from 'vitest'

import {
  LIVE_WORKER_MAX_AGE_MS,
  coveredLanes,
  createLaneCoverage,
  laneForJob,
  uncoveredLanes,
} from './lane-coverage.js'

const NOW = 1_800_000_000_000

describe('laneForJob', () => {
  it('finds the lane of transcodes and hearthis imports', () => {
    expect(laneForJob('transcode-sound')).toBe('transcode')
    expect(laneForJob('hearthis-embed-localize')).toBe('transcode')
    expect(laneForJob('hls-minio-sync')).not.toBe('transcode')
    expect(laneForJob('no-such-job')).toBeNull()
  })
})

describe('coveredLanes', () => {
  it('ignores workers whose heartbeat is stale', () => {
    const covered = coveredLanes(
      [
        { name: 'main', lanes: 'media,light,dist', updatedAt: NOW - 5_000 },
        {
          name: 'old-transcode',
          lanes: 'transcode',
          updatedAt: NOW - LIVE_WORKER_MAX_AGE_MS - 1,
        },
      ],
      NOW,
    )
    expect(covered.has('media')).toBe(true)
    expect(covered.has('transcode')).toBe(false)
  })

  it('treats a worker without a lane filter as covering every lane', () => {
    expect(uncoveredLanes([{ name: 'dev', lanes: 'all', updatedAt: NOW }], NOW)).toEqual([])
  })
})

describe('createLaneCoverage', () => {
  it('caches the registry read for a few seconds', async () => {
    const listWorkers = vi
      .fn()
      .mockResolvedValue([{ name: 't', lanes: 'transcode', updatedAt: NOW }])
    let now = NOW
    const coverage = createLaneCoverage({ listWorkers }, () => now)
    expect(await coverage.isLaneCovered('transcode')).toBe(true)
    now += 5_000
    expect(await coverage.isLaneCovered('media')).toBe(false)
    expect(listWorkers).toHaveBeenCalledTimes(1)
  })

  it('assumes covered when the registry cannot be read', async () => {
    const coverage = createLaneCoverage({
      listWorkers: vi.fn().mockRejectedValue(new Error('redis down')),
    })
    expect(await coverage.isLaneCovered('transcode')).toBe(true)
  })
})
