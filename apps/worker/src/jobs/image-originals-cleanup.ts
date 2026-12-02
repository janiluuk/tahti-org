// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { prisma as defaultPrisma, type PrismaClient } from '@tahti/db'
import { deleteObject, listObjects, type ListedObject } from '../lib/minio.js'

export const ORIGINALS_PREFIX = 'originals/'
/** Covers the presigned upload (15 min) and the save that follows it, so an
 * original or row being written right now is never taken for an orphan. */
export const IMAGE_ORIGINAL_MIN_AGE_MS = 24 * 60 * 60 * 1000
const LOOKUP_BATCH = 1000

export interface ImageOriginalsCleanupDeps {
  prisma: Pick<PrismaClient, 'imageOriginal'>
  list: (prefix: string) => AsyncIterable<ListedObject>
  deleteObject: (key: string) => Promise<void>
  now: () => Date
}

const defaultDeps: ImageOriginalsCleanupDeps = {
  prisma: defaultPrisma,
  list: listObjects,
  deleteObject,
  now: () => new Date(),
}

function directoryOf(key: string): string {
  return key.slice(0, key.lastIndexOf('/') + 1)
}

async function existingKeys(
  dirs: Iterable<string>,
  list: ImageOriginalsCleanupDeps['list'],
): Promise<Set<string>> {
  const keys = new Set<string>()
  for (const dir of dirs) {
    for await (const object of list(dir)) keys.add(object.key)
  }
  return keys
}

/** Nightly: drops `ImageOriginal` rows whose cropped image is gone, then
 * deletes stored originals that no row points at any more (image removed,
 * replaced by a new crop, or an upload that was never saved). */
export async function processImageOriginalsCleanupJob(
  deps: ImageOriginalsCleanupDeps = defaultDeps,
): Promise<{ rowsDeleted: number; originalsDeleted: number }> {
  const cutoff = new Date(deps.now().getTime() - IMAGE_ORIGINAL_MIN_AGE_MS)

  const rows = await deps.prisma.imageOriginal.findMany({
    where: { createdAt: { lt: cutoff } },
    select: { id: true, imageKey: true },
  })
  const images = await existingKeys(
    new Set(rows.map((row) => directoryOf(row.imageKey))),
    deps.list,
  )
  const goneIds = rows.filter((row) => !images.has(row.imageKey)).map((row) => row.id)
  const { count: rowsDeleted } = goneIds.length
    ? await deps.prisma.imageOriginal.deleteMany({ where: { id: { in: goneIds } } })
    : { count: 0 }

  const stale: string[] = []
  for await (const object of deps.list(ORIGINALS_PREFIX)) {
    if (object.lastModified < cutoff) stale.push(object.key)
  }
  // Read after the listing, so a re-crop that just pointed a new row at an
  // old original keeps it.
  const referenced = new Set<string>()
  for (let i = 0; i < stale.length; i += LOOKUP_BATCH) {
    const kept = await deps.prisma.imageOriginal.findMany({
      where: { originalKey: { in: stale.slice(i, i + LOOKUP_BATCH) } },
      select: { originalKey: true },
    })
    for (const row of kept) referenced.add(row.originalKey)
  }
  let originalsDeleted = 0
  for (const key of stale) {
    if (referenced.has(key)) continue
    await deps.deleteObject(key)
    originalsDeleted += 1
  }
  return { rowsDeleted, originalsDeleted }
}
