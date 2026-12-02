// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '@tahti/db'
import {
  IMAGE_ORIGINAL_MIN_AGE_MS,
  processImageOriginalsCleanupJob,
} from './image-originals-cleanup.js'

const PREFIX = `imgorig${Date.now()}`
// Far in the past so the job only sees rows this file seeds.
const NOW = new Date('2001-06-01T12:00:00Z')
const OLD = new Date(NOW.getTime() - 2 * IMAGE_ORIGINAL_MIN_AGE_MS)
const FRESH = new Date(NOW.getTime() - 60 * 1000)

let userId: string

function memoryStorage(objects: Record<string, Date>) {
  const store = new Map(Object.entries(objects))
  return {
    store,
    async *list(prefix: string) {
      for (const [key, lastModified] of store) {
        if (key.startsWith(prefix)) yield { key, sizeBytes: 1, lastModified }
      }
    },
    deleteObject: async (key: string) => {
      store.delete(key)
    },
  }
}

async function seedRow(imageKey: string, originalKey: string, createdAt = OLD) {
  await prisma.imageOriginal.create({
    data: {
      userId,
      imageKey,
      originalKey,
      cropX: 0,
      cropY: 0,
      cropWidth: 10,
      cropHeight: 10,
      createdAt,
    },
  })
}

beforeAll(async () => {
  const user = await prisma.user.create({
    data: {
      email: `${PREFIX}@example.com`,
      username: PREFIX,
      displayName: 'Image Originals',
      passwordHash: 'x',
    },
  })
  userId = user.id
})

afterAll(async () => {
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } })
  await prisma.$disconnect()
})

describe('processImageOriginalsCleanupJob', () => {
  it('drops rows whose image is gone and originals no row uses', async () => {
    const u = PREFIX
    await seedRow(`releases/${u}/r1/cover.webp`, `originals/${u}/kept.jpg`)
    await seedRow(`releases/${u}/r2/cover.webp`, `originals/${u}/gone.jpg`)
    // A re-crop: two images share one original, and one of them is gone.
    await seedRow(`collections/${u}/a.webp`, `originals/${u}/shared.jpg`)
    await seedRow(`collections/${u}/b.webp`, `originals/${u}/shared.jpg`)
    // Saved a minute ago; its image may still be on the way.
    await seedRow(`posts/${u}/new.webp`, `originals/${u}/new.jpg`, FRESH)

    const storage = memoryStorage({
      [`releases/${u}/r1/cover.webp`]: OLD,
      [`collections/${u}/a.webp`]: OLD,
      [`originals/${u}/kept.jpg`]: OLD,
      [`originals/${u}/gone.jpg`]: OLD,
      [`originals/${u}/shared.jpg`]: OLD,
      [`originals/${u}/new.jpg`]: FRESH,
      [`originals/${u}/never-saved.jpg`]: OLD,
      [`originals/${u}/uploading.jpg`]: FRESH,
    })

    const summary = await processImageOriginalsCleanupJob({
      prisma,
      list: storage.list,
      deleteObject: storage.deleteObject,
      now: () => NOW,
    })

    expect(summary).toEqual({ rowsDeleted: 2, originalsDeleted: 2 })
    const rows = await prisma.imageOriginal.findMany({
      where: { userId },
      select: { imageKey: true },
      orderBy: { imageKey: 'asc' },
    })
    expect(rows.map((r) => r.imageKey)).toEqual([
      `collections/${u}/a.webp`,
      `posts/${u}/new.webp`,
      `releases/${u}/r1/cover.webp`,
    ])
    expect([...storage.store.keys()].filter((k) => k.startsWith('originals/')).sort()).toEqual([
      `originals/${u}/kept.jpg`,
      `originals/${u}/new.jpg`,
      `originals/${u}/shared.jpg`,
      `originals/${u}/uploading.jpg`,
    ])
  })
})
