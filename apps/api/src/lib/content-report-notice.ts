// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { contentReportResolvedCopy, resolveNotificationLocale, type PrismaClient } from '@tahti/db'
import { availableUserWhere } from './listed-artist.js'

const MY_REPORTS_URL = '/settings/reports'

/** Tells a signed-in reporter that the board closed their report. Anonymous
 * reports have no one to tell. */
export async function notifyReporterOfOutcome(
  prisma: PrismaClient,
  report: {
    reporterId: string | null
    status: 'ACTIONED' | 'DISMISSED'
    targetLabel: string | null
  },
): Promise<void> {
  if (!report.reporterId) return
  const reporter = await prisma.user.findFirst({
    where: { id: report.reporterId, ...availableUserWhere },
    select: { id: true, uiLocale: true },
  })
  if (!reporter) return
  const copy = contentReportResolvedCopy(
    resolveNotificationLocale(reporter.uiLocale),
    report.status,
    report.targetLabel,
  )
  await prisma.notification.create({
    data: {
      userId: reporter.id,
      type: 'CONTENT_REPORT_RESOLVED',
      title: copy.title,
      body: copy.body,
      url: MY_REPORTS_URL,
    },
  })
}
