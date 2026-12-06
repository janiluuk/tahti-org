// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { ALL_WORKER_LANES, WORKER_JOB_LANES, type WorkerLane } from '@tahti/shared'

/** A worker whose heartbeat is older than this no longer counts as covering its lanes. */
export const LIVE_WORKER_MAX_AGE_MS = 90_000

const COVERAGE_CACHE_MS = 15_000

export interface WorkerRecord {
  name: string
  lanes: string
  updatedAt: number | null
}

export interface LaneCoverageSource {
  listWorkers(): Promise<WorkerRecord[]>
}

export function laneForJob(jobName: string): WorkerLane | null {
  for (const lane of ALL_WORKER_LANES) {
    if ((WORKER_JOB_LANES[lane] as readonly string[]).includes(jobName)) return lane
  }
  return null
}

/** Lanes some live worker covers. A worker started without --queues covers every lane. */
export function coveredLanes(workers: WorkerRecord[], now: number): Set<WorkerLane> {
  const covered = new Set<WorkerLane>()
  for (const worker of workers) {
    if (worker.updatedAt == null || now - worker.updatedAt > LIVE_WORKER_MAX_AGE_MS) continue
    const lanes = worker.lanes
      .split(',')
      .map((lane) => lane.trim())
      .filter(Boolean)
    if (lanes.length === 0 || lanes.includes('all')) {
      for (const lane of ALL_WORKER_LANES) covered.add(lane)
      continue
    }
    for (const lane of lanes) {
      if ((ALL_WORKER_LANES as string[]).includes(lane)) covered.add(lane as WorkerLane)
    }
  }
  return covered
}

export function uncoveredLanes(workers: WorkerRecord[], now: number): WorkerLane[] {
  const covered = coveredLanes(workers, now)
  return ALL_WORKER_LANES.filter((lane) => !covered.has(lane))
}

/**
 * Answers "does a live worker own this lane?" for the hand-off path, cached for
 * a few seconds so a busy queue does not read every worker hash per job. When
 * the registry cannot be read it answers true, so a Redis blip never makes a
 * small worker grab heavy jobs.
 */
export function createLaneCoverage(
  source: LaneCoverageSource,
  now: () => number = Date.now,
): { isLaneCovered(lane: WorkerLane): Promise<boolean> } {
  let cached: { at: number; covered: Set<WorkerLane> } | null = null
  return {
    async isLaneCovered(lane) {
      const at = now()
      if (!cached || at - cached.at > COVERAGE_CACHE_MS) {
        try {
          cached = { at, covered: coveredLanes(await source.listWorkers(), at) }
        } catch {
          return true
        }
      }
      return cached.covered.has(lane)
    },
  }
}
