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

/** Fields that hold one image at a time, keyed `<slot><random id>.<ext>` by
 * their upload routes. `posts/` and `media/` hold several images side by
 * side, so a newer key there does not replace an older one. */
const SINGLE_IMAGE_SLOTS = [
  /^(avatars\/[^/]+\/(?:avatar|backdrop|logo)-)[^/]+$/,
  /^(channel-backdrops\/[^/]+\/)[^/]+$/,
  /^(channel-members\/[^/]+\/[^/-]+-)[^/]+$/,
  /^(collections\/[^/]+\/[^/]+\/cover-)[^/]+$/,
  /^(releases\/[^/]+\/[^/]+\/artwork-)[^/]+$/,
  /^(sound\/[^/]+\/[^/]+\/banner-)[^/]+$/,
]

/** The field an image key was uploaded for, or null when the key's
 * directory can hold several live images. */
export function imageSlotOf(key: string): string | null {
  for (const pattern of SINGLE_IMAGE_SLOTS) {
    const match = pattern.exec(key)
    if (match) return match[1]!
  }
  return null
}

type RowRef = { id: string; imageKey: string; createdAt: Date }

/** Rows whose field has since been given a newer image with its own row: the
 * old cropped file stays in storage, so the gone-image check never frees
 * their original. */
function supersededRowIds(rows: RowRef[], cutoff: Date): string[] {
  const newestBySlot = new Map<string, RowRef>()
  for (const row of rows) {
    const slot = imageSlotOf(row.imageKey)
    if (!slot) continue
    const newest = newestBySlot.get(slot)
    if (!newest || row.createdAt > newest.createdAt) newestBySlot.set(slot, row)
  }
  return rows
    .filter((row) => {
      if (row.createdAt >= cutoff) return false
      const slot = imageSlotOf(row.imageKey)
      const newest = slot ? newestBySlot.get(slot) : undefined
      return newest !== undefined && newest.id !== row.id
    })
    .map((row) => row.id)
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

/** Nightly: drops `ImageOriginal` rows whose cropped image is gone or whose
 * field now shows a newer image, then deletes stored originals that no row
 * points at any more (image removed or replaced, or an upload that was never
 * saved). */
export async function processImageOriginalsCleanupJob(
  deps: ImageOriginalsCleanupDeps = defaultDeps,
): Promise<{ rowsDeleted: number; originalsDeleted: number }> {
  const cutoff = new Date(deps.now().getTime() - IMAGE_ORIGINAL_MIN_AGE_MS)

  const allRows = await deps.prisma.imageOriginal.findMany({
    select: { id: true, imageKey: true, createdAt: true },
  })
  const rows = allRows.filter((row) => row.createdAt < cutoff)
  const images = await existingKeys(
    new Set(rows.map((row) => directoryOf(row.imageKey))),
    deps.list,
  )
  const dropIds = new Set([
    ...rows.filter((row) => !images.has(row.imageKey)).map((row) => row.id),
    ...supersededRowIds(allRows, cutoff),
  ])
  const { count: rowsDeleted } = dropIds.size
    ? await deps.prisma.imageOriginal.deleteMany({ where: { id: { in: [...dropIds] } } })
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
