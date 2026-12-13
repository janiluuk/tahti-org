// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@prisma/client'
import { availableUserWhere } from './available-user.js'
import { resolveNotificationLocale } from './notification-copy.js'

export type JobOutcome = {
  userId: string
  outcome: 'done' | 'failed'
  title: string
  body?: string | null
  /** Finnish copy, used when the owner's `uiLocale` is Finnish. */
  fi?: { title: string; body?: string | null }
  url: string
}

/** Tells the owner how a background job they started ended — uploads that
 * fail to process, editor renders, stems, exports, imports, deliveries — so
 * they don't have to keep a page open to find out. Skips deleted or
 * suspended accounts and anyone who turned these notices off
 * (`notifyStudioJobsInApp`). Never throws: the job's own state is already saved. */
export async function notifyJobOutcome(prisma: PrismaClient, job: JobOutcome): Promise<void> {
  try {
    const user = await prisma.user.findFirst({
      where: { id: job.userId, ...availableUserWhere },
      select: { id: true, notifyStudioJobsInApp: true, uiLocale: true },
    })
    if (!user?.notifyStudioJobsInApp) return
    const copy =
      job.fi && resolveNotificationLocale(user.uiLocale) === 'fi'
        ? { title: job.fi.title, body: job.fi.body ?? null }
        : { title: job.title, body: job.body ?? null }
    await prisma.notification.create({
      data: {
        userId: user.id,
        type: job.outcome === 'done' ? 'BACKGROUND_JOB_DONE' : 'BACKGROUND_JOB_FAILED',
        title: copy.title.slice(0, 200),
        body: copy.body?.slice(0, 500) ?? null,
        url: job.url,
      },
    })
  } catch {
    // The notice is best-effort; a failed write must not fail the job.
  }
}
