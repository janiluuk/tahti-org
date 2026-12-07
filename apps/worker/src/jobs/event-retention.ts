// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'

export const EVENT_RETENTION_DELETE_BATCH = 5000

const DAY_MS = 24 * 60 * 60 * 1000

/** Raw event tables with a settled retention window (DECISIONS 2026-12-03)
 * that nothing financial reads. ListenEvent, ListenSession and Download feed
 * engagement units and grants, so they stay out until that design pass. */
export const EVENT_RETENTION_TABLES = [
  {
    key: 'smart-link-click',
    table: '"release"."SmartLinkClick"',
    column: '"createdAt"',
    envDays: 'SMART_LINK_CLICK_RETENTION_DAYS',
    defaultDays: 180,
  },
  {
    key: 'radio-play-log',
    table: '"channel"."RadioPlayLog"',
    column: '"playedAt"',
    envDays: 'RADIO_PLAY_LOG_RETENTION_DAYS',
    defaultDays: 180,
  },
] as const

export type EventRetentionKey = (typeof EVENT_RETENTION_TABLES)[number]['key']

export interface EventRetentionTableSummary {
  key: EventRetentionKey
  retentionDays: number
  expired: number
  deleted: number
}

export interface EventRetentionSummary {
  apply: boolean
  tables: EventRetentionTableSummary[]
}

export interface EventRetentionOptions {
  now?: Date
  apply?: boolean
  env?: NodeJS.ProcessEnv
  batchSize?: number
}

type Db = Pick<PrismaClient, '$queryRawUnsafe' | '$executeRawUnsafe'>

export function eventRetentionDays(
  key: EventRetentionKey,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const spec = EVENT_RETENTION_TABLES.find((t) => t.key === key)!
  const days = Number(env[spec.envDays])
  return Number.isInteger(days) && days > 0 ? days : spec.defaultDays
}

/** Deleting is opt-in: until EVENT_RETENTION_APPLY=1 the job only counts
 * what it would delete, so ops can watch a few dry runs first. */
export function eventRetentionApply(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.EVENT_RETENTION_APPLY === '1'
}

export async function processEventRetentionJob(
  prisma: Db,
  opts: EventRetentionOptions = {},
): Promise<EventRetentionSummary> {
  const env = opts.env ?? process.env
  const now = opts.now ?? new Date()
  const apply = opts.apply ?? eventRetentionApply(env)
  const batchSize = opts.batchSize ?? EVENT_RETENTION_DELETE_BATCH
  const tables: EventRetentionTableSummary[] = []

  for (const spec of EVENT_RETENTION_TABLES) {
    const retentionDays = eventRetentionDays(spec.key, env)
    const cutoff = new Date(now.getTime() - retentionDays * DAY_MS)
    const rows = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT count(*)::bigint AS n FROM ${spec.table} WHERE ${spec.column} < $1`,
      cutoff,
    )
    const expired = Number(rows[0]?.n ?? 0)
    let deleted = 0
    if (apply && expired > 0) {
      for (;;) {
        const count = await prisma.$executeRawUnsafe(
          `DELETE FROM ${spec.table} WHERE "id" = ANY(ARRAY(
            SELECT "id" FROM ${spec.table} WHERE ${spec.column} < $1
            ORDER BY ${spec.column} LIMIT $2))`,
          cutoff,
          batchSize,
        )
        deleted += count
        if (count < batchSize) break
      }
    }
    tables.push({ key: spec.key, retentionDays, expired, deleted })
  }

  console.log(
    `[event-retention] ${apply ? 'applied' : 'dry run'}: ` +
      tables
        .map((t) => `${t.key} ${t.expired} past ${t.retentionDays}d, deleted ${t.deleted}`)
        .join('; '),
  )
  return { apply, tables }
}
