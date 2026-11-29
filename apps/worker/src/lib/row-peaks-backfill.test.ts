// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it, vi } from 'vitest'

vi.mock('@tahti/db', () => ({ Prisma: { DbNull: 'DbNull' } }))

import {
  parseRowPeaksBackfillArgs,
  rowPeaksBackfillWhere,
  runRowPeaksBackfill,
  type RowPeaksBackfillDb,
  type RowPeaksBackfillQueue,
} from './row-peaks-backfill.js'

function fakeDb(ids: string[]): RowPeaksBackfillDb & { takes: number[] } {
  const sorted = [...ids].sort()
  const takes: number[] = []
  return {
    takes,
    sound: {
      count: vi.fn(async () => sorted.length),
      findMany: vi.fn(async ({ where, take }) => {
        takes.push(take)
        const after = (where.id as { gt?: string } | undefined)?.gt
        return sorted
          .filter((id) => after === undefined || id > after)
          .slice(0, take)
          .map((id) => ({ id }))
      }),
    },
  }
}

function fakeQueue(states: Record<string, string> = {}) {
  const removed: string[] = []
  const add = vi.fn(
    async (_name: string, _data: { itemId: string }, _opts: Record<string, unknown>) => undefined,
  )
  const queue: RowPeaksBackfillQueue = {
    getJob: vi.fn(async (jobId: string) =>
      states[jobId]
        ? {
            getState: async () => states[jobId]!,
            remove: async () => {
              removed.push(jobId)
            },
          }
        : undefined,
    ),
    add,
  }
  return { queue, add, removed }
}

describe('rowPeaksBackfillWhere', () => {
  it('selects READY sounds with audio and null peaks, after the cursor', () => {
    expect(rowPeaksBackfillWhere('s5')).toEqual({
      status: 'READY',
      peaks: { equals: 'DbNull' },
      OR: [{ flacKey: { not: null } }, { rawKey: { not: null } }, { mp3Key: { not: null } }],
      id: { gt: 's5' },
    })
    expect(rowPeaksBackfillWhere()).not.toHaveProperty('id')
  })
})

describe('runRowPeaksBackfill', () => {
  it('pages through every missing sound in batches when the limit is 0', async () => {
    const db = fakeDb(['s1', 's2', 's3', 's4', 's5'])
    const { queue, add } = fakeQueue()

    const summary = await runRowPeaksBackfill(db, queue, {
      dryRun: false,
      limit: 0,
      batchSize: 2,
    })

    expect(summary).toEqual({
      missing: 5,
      selected: 5,
      enqueued: 5,
      alreadyQueued: 0,
      dryRun: false,
    })
    expect(db.takes).toEqual([2, 2, 2, 2])
    expect(add).toHaveBeenCalledWith(
      'backfill-editor-peaks',
      { itemId: 's1' },
      expect.objectContaining({ jobId: 'backfill-editor-peaks-s1', priority: 10 }),
    )
  })

  it('stops at the limit, shrinking the last batch', async () => {
    const db = fakeDb(['s1', 's2', 's3', 's4', 's5'])
    const { queue, add } = fakeQueue()

    const summary = await runRowPeaksBackfill(db, queue, {
      dryRun: false,
      limit: 3,
      batchSize: 2,
    })

    expect(summary.selected).toBe(3)
    expect(db.takes).toEqual([2, 1])
    expect(add.mock.calls.map((call) => call[1].itemId)).toEqual(['s1', 's2', 's3'])
  })

  it('counts without touching the queue on a dry run', async () => {
    const db = fakeDb(['s1', 's2', 's3'])

    const summary = await runRowPeaksBackfill(db, null, {
      dryRun: true,
      limit: 2,
      batchSize: 10,
    })

    expect(summary).toEqual({
      missing: 3,
      selected: 2,
      enqueued: 0,
      alreadyQueued: 0,
      dryRun: true,
    })
  })

  it('skips sounds with a pending job and re-adds ones whose job finished', async () => {
    const db = fakeDb(['s1', 's2', 's3'])
    const { queue, add, removed } = fakeQueue({
      'backfill-editor-peaks-s1': 'waiting',
      'backfill-editor-peaks-s2': 'failed',
    })

    const summary = await runRowPeaksBackfill(db, queue, {
      dryRun: false,
      limit: 0,
      batchSize: 10,
    })

    expect(summary.alreadyQueued).toBe(1)
    expect(summary.enqueued).toBe(2)
    expect(removed).toEqual(['backfill-editor-peaks-s2'])
    expect(add.mock.calls.map((call) => call[1].itemId)).toEqual(['s2', 's3'])
  })

  it('refuses a real run without a queue', async () => {
    await expect(
      runRowPeaksBackfill(fakeDb([]), null, { dryRun: false, limit: 1, batchSize: 1 }),
    ).rejects.toThrow(/queue is required/)
  })
})

describe('parseRowPeaksBackfillArgs', () => {
  it('defaults to a capped real run', () => {
    expect(parseRowPeaksBackfillArgs([])).toEqual({ dryRun: false, limit: 500, batchSize: 100 })
  })

  it('reads --dry-run, --limit and --batch', () => {
    expect(parseRowPeaksBackfillArgs(['--dry-run', '--limit', '0', '--batch', '25'])).toEqual({
      dryRun: true,
      limit: 0,
      batchSize: 25,
    })
  })

  it('rejects bad numbers', () => {
    expect(() => parseRowPeaksBackfillArgs(['--limit', 'lots'])).toThrow(/--limit/)
    expect(() => parseRowPeaksBackfillArgs(['--batch', '0'])).toThrow(/--batch/)
  })
})
