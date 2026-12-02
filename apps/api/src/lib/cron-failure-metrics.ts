// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { WORKER_CRON_JOBS, cronTaskNames } from '@tahti/shared'

/** Enough history for a few runs of three BullMQ attempts each. */
const RECENT_ATTEMPTS = 20
/** Cron attempts retry after 5 s and 10 s (cron-scheduler backoff); a longer
 * gap means the next scheduled run, not a retry. */
const RETRY_GAP_MS = 30_000

export interface CronAttempt {
  startedAt: Date
  finishedAt: Date | null
  outcome: 'SUCCESS' | 'ERROR' | null
}

/** Failed scheduled runs since the last successful one, newest attempt first.
 * Retries of one run count once; a run still in progress is ignored. */
export function consecutiveFailedRuns(attemptsNewestFirst: CronAttempt[]): number {
  let failures = 0
  let newer: CronAttempt | null = null
  for (const attempt of attemptsNewestFirst) {
    if (!attempt.outcome) continue
    const retryOfNewer =
      newer !== null &&
      attempt.outcome === 'ERROR' &&
      newer.startedAt.getTime() - (attempt.finishedAt ?? attempt.startedAt).getTime() <=
        RETRY_GAP_MS
    newer = attempt
    if (retryOfNewer) continue
    if (attempt.outcome === 'SUCCESS') break
    failures++
  }
  return failures
}

type AttemptRow = CronAttempt & { jobName: string }

export async function collectCronFailureMetrics(
  prisma: PrismaClient,
  jobNames: string[] = WORKER_CRON_JOBS.flatMap(cronTaskNames),
): Promise<Map<string, number>> {
  const rows = await prisma.$queryRaw<AttemptRow[]>`
    SELECT r."jobName", r."startedAt", r."finishedAt", r."outcome"::text AS "outcome"
    FROM unnest(${jobNames}::text[]) AS job(name)
    CROSS JOIN LATERAL (
      SELECT * FROM "admin"."CronRun"
      WHERE "jobName" = job.name
      ORDER BY "startedAt" DESC
      LIMIT ${RECENT_ATTEMPTS}
    ) AS r
    ORDER BY r."jobName", r."startedAt" DESC`
  const byJob = new Map<string, AttemptRow[]>(jobNames.map((name) => [name, []]))
  for (const row of rows) byJob.get(row.jobName)?.push(row)
  return new Map([...byJob].map(([name, attempts]) => [name, consecutiveFailedRuns(attempts)]))
}

export function renderCronFailureMetricLines(failures: Map<string, number>): string[] {
  return [
    '# HELP tahti_cron_consecutive_failures Failed scheduled runs of a worker cron job since its last success (retries count once).',
    '# TYPE tahti_cron_consecutive_failures gauge',
    ...[...failures].map(
      ([name, count]) => `tahti_cron_consecutive_failures{cron="${name}"} ${count}`,
    ),
  ]
}
