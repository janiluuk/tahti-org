// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { Prisma } from '@tahti/db'
import { clearFinishedJob } from '@tahti/shared'

export const ROW_PEAKS_BACKFILL_JOB = 'backfill-editor-peaks'

/** Same job id as the daily sweep, so the two never queue one sound twice. */
export function rowPeaksBackfillJobId(soundId: string): string {
  return `${ROW_PEAKS_BACKFILL_JOB}-${soundId}`
}

/** READY sounds with audio and no track-row waveform. An empty `peaks` array
 * marks a sound the job already tried, so it is not picked again. */
export function rowPeaksBackfillWhere(afterId?: string): Prisma.SoundWhereInput {
  return {
    status: 'READY',
    peaks: { equals: Prisma.DbNull },
    OR: [{ flacKey: { not: null } }, { rawKey: { not: null } }, { mp3Key: { not: null } }],
    ...(afterId ? { id: { gt: afterId } } : {}),
  }
}

export type RowPeaksBackfillDb = {
  sound: {
    count(args: { where: Prisma.SoundWhereInput }): Promise<number>
    findMany(args: {
      where: Prisma.SoundWhereInput
      select: { id: true }
      orderBy: { id: 'asc' }
      take: number
    }): Promise<{ id: string }[]>
  }
}

type JobLookup = { getState(): Promise<string>; remove(): Promise<void> }

export type RowPeaksBackfillQueue = {
  getJob(jobId: string): Promise<JobLookup | undefined | null>
  add(name: string, data: { itemId: string }, opts: Record<string, unknown>): Promise<unknown>
}

export type RowPeaksBackfillOptions = {
  dryRun: boolean
  /** Most sounds to enqueue in this run; 0 means no cap. */
  limit: number
  batchSize: number
}

export type RowPeaksBackfillSummary = {
  missing: number
  selected: number
  enqueued: number
  alreadyQueued: number
  dryRun: boolean
}

const PENDING_STATES = new Set(['waiting', 'delayed', 'active', 'prioritized', 'waiting-children'])

/**
 * Pages through sounds missing row peaks by id and enqueues the existing
 * backfill-editor-peaks job for each. Sounds whose job is still pending are
 * left alone, so re-running the backfill does not pile up duplicate work.
 */
export async function runRowPeaksBackfill(
  db: RowPeaksBackfillDb,
  queue: RowPeaksBackfillQueue | null,
  options: RowPeaksBackfillOptions,
): Promise<RowPeaksBackfillSummary> {
  const missing = await db.sound.count({ where: rowPeaksBackfillWhere() })
  const summary: RowPeaksBackfillSummary = {
    missing,
    selected: 0,
    enqueued: 0,
    alreadyQueued: 0,
    dryRun: options.dryRun,
  }
  if (!options.dryRun && !queue) throw new Error('A queue is required unless dryRun is set')

  let cursor: string | undefined
  for (;;) {
    const take =
      options.limit > 0
        ? Math.min(options.batchSize, options.limit - summary.selected)
        : options.batchSize
    if (take <= 0) break
    const page = await db.sound.findMany({
      where: rowPeaksBackfillWhere(cursor),
      select: { id: true },
      orderBy: { id: 'asc' },
      take,
    })
    if (page.length === 0) break
    cursor = page[page.length - 1]!.id
    summary.selected += page.length

    if (options.dryRun || !queue) continue
    for (const { id } of page) {
      const jobId = rowPeaksBackfillJobId(id)
      const existing = await queue.getJob(jobId)
      if (existing && PENDING_STATES.has(await existing.getState())) {
        summary.alreadyQueued += 1
        continue
      }
      await clearFinishedJob(queue, jobId)
      await queue.add(
        ROW_PEAKS_BACKFILL_JOB,
        { itemId: id },
        {
          jobId,
          // BullMQ runs unprioritised jobs first, so new uploads' transcodes
          // on the shared media queue are not stuck behind the backfill.
          priority: 10,
          removeOnComplete: true,
          removeOnFail: 50,
        },
      )
      summary.enqueued += 1
    }
  }
  return summary
}

function wholeNumberArg(args: readonly string[], flag: string, fallback: number): number {
  const idx = args.indexOf(flag)
  if (idx === -1) return fallback
  const value = Number(args[idx + 1])
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${flag} needs a whole number, got ${args[idx + 1] ?? 'nothing'}`)
  }
  return value
}

export function parseRowPeaksBackfillArgs(args: readonly string[]): RowPeaksBackfillOptions {
  const batchSize = wholeNumberArg(args, '--batch', 100)
  if (batchSize === 0) throw new Error('--batch must be at least 1')
  return {
    dryRun: args.includes('--dry-run'),
    limit: wholeNumberArg(args, '--limit', 500),
    batchSize,
  }
}
