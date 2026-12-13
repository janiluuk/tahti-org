// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { resolveEmailLocale, type EmailLocale } from '@tahti/shared'

/** Each user's notification language (`uiLocale`, English when unset). */
export async function notificationLocales(
  prisma: PrismaClient,
  userIds: string[],
): Promise<(userId: string) => EmailLocale> {
  const rows = userIds.length
    ? await prisma.user.findMany({
        where: { id: { in: [...new Set(userIds)] } },
        select: { id: true, uiLocale: true },
      })
    : []
  const byId = new Map(rows.map((row) => [row.id, resolveEmailLocale(row.uiLocale)]))
  return (userId) => byId.get(userId) ?? 'en'
}
