// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { importClutterReason } from '../lib/event-import-filter.js'

const CITY_SOURCE_PREFIX = 'linkedevents-'

/**
 * Removes upcoming imported listings from club, ICS, Facebook and Discord
 * sources that the import filter now rejects: a source keeps returning such a
 * row as a skip, which never touched the copy already published. City
 * listings have their own sweep in the city importer. Rows with comments stay.
 */
export async function processSweepImportedEventClutterJob(
  prisma: PrismaClient,
  now: Date = new Date(),
): Promise<{ checked: number; removed: number }> {
  const rows = await prisma.artistEvent.findMany({
    where: {
      externalSource: { not: null },
      NOT: { externalSource: { startsWith: CITY_SOURCE_PREFIX } },
      startAt: { gte: now },
      status: { in: ['DRAFT', 'PUBLISHED'] },
      comments: { none: {} },
    },
    select: { id: true, title: true, place: true, description: true },
  })
  const clutter = rows
    .filter(
      (row) =>
        importClutterReason({
          title: row.title,
          place: row.place,
          description: row.description,
        }) !== null,
    )
    .map((row) => row.id)
  if (clutter.length === 0) return { checked: rows.length, removed: 0 }
  const deleted = await prisma.artistEvent.deleteMany({ where: { id: { in: clutter } } })
  console.log(JSON.stringify({ component: 'sweep-imported-event-clutter', removed: deleted.count }))
  return { checked: rows.length, removed: deleted.count }
}
