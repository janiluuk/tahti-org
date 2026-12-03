// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'

export const DEFAULT_CHAT_REMOVED_RETENTION_DAYS = 30
export const CHAT_REMOVED_DELETE_BATCH = 5000

const DAY_MS = 24 * 60 * 60 * 1000

export interface ChatRemovedRetentionOptions {
  now?: Date
  retentionDays?: number
  batchSize?: number
}

export interface ChatRemovedRetentionSummary {
  deleted: number
  batches: number
  retentionDays: number
}

type Db = Pick<PrismaClient, '$executeRaw'>

export function chatRemovedRetentionDays(env: NodeJS.ProcessEnv = process.env): number {
  const days = Number(env.CHAT_REMOVED_RETENTION_DAYS)
  return Number.isInteger(days) && days > 0 ? days : DEFAULT_CHAT_REMOVED_RETENTION_DAYS
}

export async function processChatRemovedRetentionJob(
  prisma: Db,
  opts: ChatRemovedRetentionOptions = {},
): Promise<ChatRemovedRetentionSummary> {
  const now = opts.now ?? new Date()
  const retentionDays = opts.retentionDays ?? chatRemovedRetentionDays()
  const batchSize = opts.batchSize ?? CHAT_REMOVED_DELETE_BATCH
  const cutoff = new Date(now.getTime() - retentionDays * DAY_MS)

  let deleted = 0
  let batches = 0
  for (;;) {
    const count = await prisma.$executeRaw`
      DELETE FROM "chat"."ChatMessage" WHERE "id" = ANY(ARRAY(
        SELECT "id" FROM "chat"."ChatMessage"
        WHERE "removedAt" IS NOT NULL
          AND "removedAt" < ${cutoff}
        ORDER BY "removedAt"
        LIMIT ${batchSize}
      ))`
    batches++
    deleted += count
    if (count < batchSize) break
  }

  console.log(
    `[chat-removed-retention] deleted ${deleted} ChatMessage rows with removedAt older than ` +
      `${retentionDays}d in ${batches} batches`,
  )
  return { deleted, batches, retentionDays }
}
