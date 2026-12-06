// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

// Self-registration for the admin "worker nodes" view (apps/api/src/routes/
// admin/workers.ts). Deliberately no static list of hosts anywhere — a
// worker announces itself once at boot and heartbeats afterward, so the
// fleet the admin page shows always matches what's actually running instead
// of drifting from whatever the deploy topology looked like when someone
// last hand-maintained a list.
//
// A worker that stops heartbeating is NOT removed from `workers:known`
// immediately — it keeps showing up as offline, which is the point of a
// status page. But a worker identity that never comes back (renamed lane,
// decommissioned host, ephemeral hostname-fallback name from a run without
// WORKER_NAME set) would otherwise accumulate in Redis forever, so entries
// stale past STALE_PRUNE_MS are reaped — see pruneStaleWorkers().

import type { RedisClientType } from 'redis'
import os from 'node:os'
import { getSharedRedis } from './redis.js'

const KNOWN_SET_KEY = 'workers:known'
const HISTORY_LIMIT = 20
const STALE_PRUNE_MS = 90 * 24 * 60 * 60 * 1000

export type WorkerJobStatus = 'active' | 'completed' | 'failed'

export interface WorkerJobEvent {
  jobId: string
  jobName: string
  status: WorkerJobStatus
  at: number
  errorMessage?: string
}

export function resolveWorkerName(): string {
  return process.env.WORKER_NAME?.trim() || os.hostname()
}

async function getClient(): Promise<RedisClientType | null> {
  try {
    return await getSharedRedis()
  } catch (err) {
    console.error('[worker-registry] redis connect failed:', err)
    return null
  }
}

function workerKey(name: string): string {
  return `worker:${name}`
}

function historyKey(name: string): string {
  return `worker:${name}:history`
}

export async function registerWorker(name: string, lanes: string[]): Promise<void> {
  const c = await getClient()
  if (!c) return
  const now = String(Date.now())
  await c.sAdd(KNOWN_SET_KEY, name)
  await c.hSet(workerKey(name), {
    lanes: lanes.join(','),
    hostname: os.hostname(),
    pid: String(process.pid),
    startedAt: now,
    updatedAt: now,
    status: 'idle',
  })
}

export async function heartbeat(name: string): Promise<void> {
  const c = await getClient()
  if (!c) return
  await c.hSet(workerKey(name), { updatedAt: String(Date.now()) })
}

export async function recordJobEvent(name: string, event: WorkerJobEvent): Promise<void> {
  const c = await getClient()
  if (!c) return
  await c.hSet(workerKey(name), {
    updatedAt: String(event.at),
    status: event.status === 'active' ? 'processing' : 'idle',
    lastJobName: event.jobName,
    lastJobId: event.jobId,
    lastJobStatus: event.status,
    lastJobAt: String(event.at),
  })
  await c.lPush(historyKey(name), JSON.stringify(event))
  await c.lTrim(historyKey(name), 0, HISTORY_LIMIT - 1)
}

/**
 * Reap worker identities that haven't heartbeated in STALE_PRUNE_MS, or
 * whose hash has already gone missing. Called on an interval from
 * apps/worker/src/index.ts — safe to call from any/every worker process,
 * since it only removes entries that are well past the "still useful as an
 * offline status" window.
 */
export async function pruneStaleWorkers(): Promise<string[]> {
  const c = await getClient()
  if (!c) return []
  const names = await c.sMembers(KNOWN_SET_KEY)
  const pruned: string[] = []
  for (const name of names) {
    const hash = await c.hGetAll(workerKey(name))
    const updatedAt = hash.updatedAt ? Number(hash.updatedAt) : null
    const isStale =
      Object.keys(hash).length === 0 || updatedAt == null || Date.now() - updatedAt > STALE_PRUNE_MS
    if (!isStale) continue
    await c.sRem(KNOWN_SET_KEY, name)
    await c.del(workerKey(name))
    await c.del(historyKey(name))
    pruned.push(name)
  }
  return pruned
}

/** Every known worker with its lanes and last heartbeat, for lane coverage checks. */
export async function listWorkers(): Promise<
  { name: string; lanes: string; updatedAt: number | null }[]
> {
  const c = await getClient()
  if (!c) throw new Error('worker registry unavailable')
  const names = await c.sMembers(KNOWN_SET_KEY)
  const workers = []
  for (const name of names) {
    const hash = await c.hGetAll(workerKey(name))
    if (Object.keys(hash).length === 0) continue
    workers.push({
      name,
      lanes: hash.lanes ?? '',
      updatedAt: hash.updatedAt ? Number(hash.updatedAt) : null,
    })
  }
  return workers
}
