// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, describe, expect, it } from 'vitest'
import { prisma } from '@tahti/db'
import {
  collectCronFailureMetrics,
  consecutiveFailedRuns,
  renderCronFailureMetricLines,
  type CronAttempt,
} from './cron-failure-metrics.js'

const DAY = 24 * 60 * 60 * 1000
const T0 = Date.parse('2026-12-01T03:35:00Z')

/** One scheduled run `daysAgo` days back with its attempts' outcomes, oldest
 * attempt first, each attempt retried 5 s after the previous one ended. */
function dailyRun(daysAgo: number, ...outcomes: Array<'SUCCESS' | 'ERROR'>): CronAttempt[] {
  let at = T0 - daysAgo * DAY
  return outcomes
    .map((outcome) => {
      const attempt = { startedAt: new Date(at), finishedAt: new Date(at + 2000), outcome }
      at += 7000
      return attempt
    })
    .reverse()
}

describe('consecutiveFailedRuns', () => {
  it('counts three failed daily runs, each with its retries, as three', () => {
    const attempts = [
      ...dailyRun(0, 'ERROR', 'ERROR', 'ERROR'),
      ...dailyRun(1, 'ERROR', 'ERROR', 'ERROR'),
      ...dailyRun(2, 'ERROR', 'ERROR', 'ERROR'),
      ...dailyRun(3, 'SUCCESS'),
    ]
    expect(consecutiveFailedRuns(attempts)).toBe(3)
  })

  it('counts one failed run with three attempts once', () => {
    expect(consecutiveFailedRuns(dailyRun(0, 'ERROR', 'ERROR', 'ERROR'))).toBe(1)
  })

  it('resets when the newest run succeeded, even after a retry', () => {
    const attempts = [
      ...dailyRun(0, 'ERROR', 'SUCCESS'),
      ...dailyRun(1, 'ERROR', 'ERROR', 'ERROR'),
      ...dailyRun(2, 'ERROR', 'ERROR', 'ERROR'),
    ]
    expect(consecutiveFailedRuns(attempts)).toBe(0)
  })

  it('ignores a run still in progress', () => {
    const running: CronAttempt = { startedAt: new Date(T0 + DAY), finishedAt: null, outcome: null }
    expect(consecutiveFailedRuns([running, ...dailyRun(0, 'ERROR')])).toBe(1)
  })
})

describe('renderCronFailureMetricLines', () => {
  it('exports one gauge per cron job', () => {
    const lines = renderCronFailureMetricLines(
      new Map([
        ['import-helsinki-music-events', 3],
        ['import-music-news', 0],
      ]),
    )
    expect(lines).toContain(
      'tahti_cron_consecutive_failures{cron="import-helsinki-music-events"} 3',
    )
    expect(lines).toContain('tahti_cron_consecutive_failures{cron="import-music-news"} 0')
  })
})

describe('collectCronFailureMetrics', () => {
  const JOB = 'cron-failure-metrics-test-job'

  afterAll(async () => {
    await prisma.cronRun.deleteMany({ where: { jobName: JOB } })
  })

  it('reads the newest attempts per job from the cron run log', async () => {
    const attempts = [
      ...dailyRun(0, 'ERROR', 'ERROR', 'ERROR'),
      ...dailyRun(1, 'ERROR'),
      ...dailyRun(2, 'ERROR', 'ERROR'),
      ...dailyRun(3, 'SUCCESS'),
    ]
    await prisma.cronRun.createMany({
      data: attempts.map((attempt) => ({ jobName: JOB, ...attempt })),
    })
    const failures = await collectCronFailureMetrics(prisma, [JOB, `${JOB}-never-ran`])
    expect(failures).toEqual(
      new Map([
        [JOB, 3],
        [`${JOB}-never-ran`, 0],
      ]),
    )
  })
})
