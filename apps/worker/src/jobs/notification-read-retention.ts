// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'

export const DEFAULT_NOTIFICATION_READ_RETENTION_DAYS = 180
export const NOTIFICATION_DELETE_BATCH = 5000

const DAY_MS = 24 * 60 * 60 * 1000

export interface NotificationReadRetentionOptions {
  now?: Date
  retentionDays?: number
  batchSize?: number
}

export interface NotificationReadRetentionSummary {
  deleted: number
  batches: number
  retentionDays: number
}

type Db = Pick<PrismaClient, '$executeRaw'>

export function notificationReadRetentionDays(env: NodeJS.ProcessEnv = process.env): number {
  const days = Number(env.NOTIFICATION_READ_RETENTION_DAYS)
  return Number.isInteger(days) && days > 0 ? days : DEFAULT_NOTIFICATION_READ_RETENTION_DAYS
}

export async function processNotificationReadRetentionJob(
  prisma: Db,
  opts: NotificationReadRetentionOptions = {},
): Promise<NotificationReadRetentionSummary> {
  const now = opts.now ?? new Date()
  const retentionDays = opts.retentionDays ?? notificationReadRetentionDays()
  const batchSize = opts.batchSize ?? NOTIFICATION_DELETE_BATCH
  const cutoff = new Date(now.getTime() - retentionDays * DAY_MS)

  let deleted = 0
  let batches = 0
  for (;;) {
    const count = await prisma.$executeRaw`
      DELETE FROM "core"."Notification" WHERE "id" = ANY(ARRAY(
        SELECT "id" FROM "core"."Notification"
        WHERE "sticky" = false
          AND "readAt" IS NOT NULL
          AND "createdAt" < ${cutoff}
        ORDER BY "createdAt"
        LIMIT ${batchSize}
      ))`
    batches++
    deleted += count
    if (count < batchSize) break
  }

  console.log(
    `[notification-read-retention] deleted ${deleted} read non-sticky Notification rows ` +
      `in ${batches} batches (older than ${retentionDays}d)`,
  )
  return { deleted, batches, retentionDays }
}
