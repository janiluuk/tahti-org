// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it, vi } from 'vitest'
import {
  processBackdropVideoBackfill,
  selectBackdropVideosMissingRenditions,
  type BackdropBackfillDeps,
} from './backdrop-video-backfill.js'

const NOW = new Date('2026-11-30T03:00:00Z')
const OLD = new Date('2026-11-01T00:00:00Z')

function obj(key: string, lastModified: Date = OLD) {
  return { key, lastModified }
}

describe('selectBackdropVideosMissingRenditions', () => {
  it('returns video originals without a 720p rendition, ignoring images, renditions and fresh uploads', () => {
    const objects = [
      obj('channel-backdrops/a/done.mp4'),
      obj('channel-backdrops/a/done.mp4.h720.mp4'),
      obj('channel-backdrops/a/done.mp4.h1080.mp4'),
      obj('channel-backdrops/a/done.mp4.poster.jpg'),
      obj('channel-backdrops/a/partial.webm'),
      obj('channel-backdrops/a/partial.webm.h1080.mp4'),
      obj('channel-backdrops/b/legacy.MOV'),
      obj('channel-backdrops/b/still.png'),
      obj('channel-backdrops/b/fresh.mp4', new Date(NOW.getTime() - 5 * 60 * 1000)),
    ]
    expect(selectBackdropVideosMissingRenditions(objects, NOW)).toEqual([
      'channel-backdrops/a/partial.webm',
      'channel-backdrops/b/legacy.MOV',
    ])
  })
})

/** Every listed channel backdrop counts as shown somewhere. */
class EveryKey extends Set<string> {
  override has(): boolean {
    return true
  }
}

function deps(overrides: Partial<BackdropBackfillDeps> = {}): BackdropBackfillDeps {
  return {
    listObjects: vi.fn().mockResolvedValue([]),
    referencedKeys: vi.fn().mockResolvedValue(new EveryKey()),
    exists: vi.fn().mockResolvedValue(false),
    transcode: vi.fn().mockResolvedValue({ status: 'done', outputs: [] }),
    now: () => NOW,
    order: (keys) => keys,
    ...overrides,
  }
}

describe('processBackdropVideoBackfill', () => {
  it('lists the backdrop prefix once and transcodes at most five per run', async () => {
    const objects = Array.from({ length: 8 }, (_, i) => obj(`channel-backdrops/a/v${i}.mp4`))
    const d = deps({ listObjects: vi.fn().mockResolvedValue(objects) })
    const result = await processBackdropVideoBackfill(d)
    expect(d.listObjects).toHaveBeenCalledTimes(1)
    expect(d.listObjects).toHaveBeenCalledWith('channel-backdrops/')
    expect(d.transcode).toHaveBeenCalledTimes(5)
    expect(result.missing).toBe(8)
    expect(result.results.map((r) => r.key)).toEqual(
      ['v0', 'v1', 'v2', 'v3', 'v4'].map((n) => `channel-backdrops/a/${n}.mp4`),
    )
  })

  it('records skips and failures per key and keeps going', async () => {
    const transcode = vi
      .fn()
      .mockResolvedValueOnce({ status: 'skipped', reason: 'no video stream' })
      .mockRejectedValueOnce(new Error('encoder crashed'))
      .mockResolvedValueOnce({ status: 'done', outputs: [] })
    const d = deps({
      listObjects: vi
        .fn()
        .mockResolvedValue([
          obj('channel-backdrops/a/1.mp4'),
          obj('channel-backdrops/a/2.mp4'),
          obj('channel-backdrops/a/3.mp4'),
        ]),
      transcode,
    })
    expect((await processBackdropVideoBackfill(d)).results).toEqual([
      { key: 'channel-backdrops/a/1.mp4', status: 'skipped', reason: 'no video stream' },
      { key: 'channel-backdrops/a/2.mp4', status: 'failed', reason: 'encoder crashed' },
      { key: 'channel-backdrops/a/3.mp4', status: 'done' },
    ])
  })

  it('does nothing when every video already has renditions', async () => {
    const d = deps({
      listObjects: vi
        .fn()
        .mockResolvedValue([
          obj('channel-backdrops/a/x.mp4'),
          obj('channel-backdrops/a/x.mp4.h720.mp4'),
        ]),
    })
    expect(await processBackdropVideoBackfill(d)).toEqual({ missing: 0, results: [] })
    expect(d.transcode).not.toHaveBeenCalled()
  })
  it('leaves channel backdrops that nothing shows any more without copies', async () => {
    const d = deps({
      listObjects: vi
        .fn()
        .mockResolvedValue([
          obj('channel-backdrops/a/used.mp4'),
          obj('channel-backdrops/a/old.mp4'),
        ]),
      referencedKeys: vi.fn().mockResolvedValue(new Set(['channel-backdrops/a/used.mp4'])),
    })
    const result = await processBackdropVideoBackfill(d)
    expect(result.results.map((r) => r.key)).toEqual(['channel-backdrops/a/used.mp4'])
  })

  it('transcodes collection and sound background videos that have no copies yet', async () => {
    const stored = new Set([
      'collections/a/loop.mp4',
      'sound/a/s1/bg.webm',
      'sound/a/s1/bg.webm.h720.mp4',
    ])
    const d = deps({
      referencedKeys: vi
        .fn()
        .mockResolvedValue(
          new Set(['collections/a/loop.mp4', 'sound/a/s1/bg.webm', 'media/a/deleted.mp4']),
        ),
      exists: vi.fn(async (key: string) => stored.has(key)),
    })
    const result = await processBackdropVideoBackfill(d)
    expect(result.missing).toBe(1)
    expect(d.transcode).toHaveBeenCalledWith('collections/a/loop.mp4')
    expect(d.transcode).toHaveBeenCalledTimes(1)
  })
})
