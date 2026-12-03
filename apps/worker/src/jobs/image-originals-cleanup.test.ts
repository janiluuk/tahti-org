// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '@tahti/db'
import {
  IMAGE_ORIGINAL_MIN_AGE_MS,
  imageSlotOf,
  processImageOriginalsCleanupJob,
} from './image-originals-cleanup.js'

const PREFIX = `imgorig${Date.now()}`
// Far in the past so the job only sees rows this file seeds.
const NOW = new Date('2001-06-01T12:00:00Z')
const OLD = new Date(NOW.getTime() - 2 * IMAGE_ORIGINAL_MIN_AGE_MS)
const OLDER = new Date(OLD.getTime() - 60 * 60 * 1000)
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

  it('drops rows and originals of an image the field has since replaced', async () => {
    await prisma.imageOriginal.deleteMany({ where: { userId } })
    const u = `${PREFIX}r`
    const cover = (id: string) => `collections/${u}/mix/cover-${id}.webp`
    const avatar = (id: string) => `avatars/${u}/avatar-${id}.webp`
    // Replaced cover: the old cropped file stays, its original goes.
    await seedRow(cover('old'), `originals/${u}/old.jpg`, OLDER)
    await seedRow(cover('new'), `originals/${u}/new.jpg`)
    // Re-crop: the newer image reuses the same original, which stays.
    await seedRow(avatar('first'), `originals/${u}/face.jpg`, OLDER)
    await seedRow(avatar('recrop'), `originals/${u}/face.jpg`)
    // A newer image saved a minute ago still replaces the old one.
    await seedRow(`sound/${u}/s1/banner-old.webp`, `originals/${u}/banner-old.jpg`, OLDER)
    await seedRow(`sound/${u}/s1/banner-new.webp`, `originals/${u}/banner-new.jpg`, FRESH)
    // Post images sit side by side; neither replaces the other.
    await seedRow(`posts/${u}/p1/image-a.webp`, `originals/${u}/post-a.jpg`, OLDER)
    await seedRow(`posts/${u}/p1/image-b.webp`, `originals/${u}/post-b.jpg`)

    const images = [
      cover('old'),
      cover('new'),
      avatar('first'),
      avatar('recrop'),
      `sound/${u}/s1/banner-old.webp`,
      `sound/${u}/s1/banner-new.webp`,
      `posts/${u}/p1/image-a.webp`,
      `posts/${u}/p1/image-b.webp`,
    ]
    const originals = ['old', 'new', 'face', 'banner-old', 'banner-new', 'post-a', 'post-b']
    const storage = memoryStorage(
      Object.fromEntries([
        ...images.map((key) => [key, OLD] as const),
        ...originals.map((name) => [`originals/${u}/${name}.jpg`, OLD] as const),
      ]),
    )

    const summary = await processImageOriginalsCleanupJob({
      prisma,
      list: storage.list,
      deleteObject: storage.deleteObject,
      now: () => NOW,
    })

    expect(summary).toEqual({ rowsDeleted: 3, originalsDeleted: 2 })
    const rows = await prisma.imageOriginal.findMany({
      where: { imageKey: { contains: `/${u}/` } },
      select: { imageKey: true },
      orderBy: { imageKey: 'asc' },
    })
    expect(rows.map((r) => r.imageKey)).toEqual([
      avatar('recrop'),
      cover('new'),
      `posts/${u}/p1/image-a.webp`,
      `posts/${u}/p1/image-b.webp`,
      `sound/${u}/s1/banner-new.webp`,
    ])
    expect([...storage.store.keys()].filter((k) => k.startsWith(`originals/${u}/`)).sort()).toEqual(
      ['banner-new', 'face', 'new', 'post-a', 'post-b'].map((n) => `originals/${u}/${n}.jpg`),
    )
    for (const key of images) expect(storage.store.has(key)).toBe(true)
  })
})

describe('imageSlotOf', () => {
  it('names single-image fields and leaves shared folders out', () => {
    expect(imageSlotOf('avatars/ann/logo-abc12345.png')).toBe('avatars/ann/logo-')
    expect(imageSlotOf('channel-backdrops/ann/abcdefghij.jpg')).toBe('channel-backdrops/ann/')
    expect(imageSlotOf('channel-members/ann/cm1abc-abc12345.png')).toBe(
      'channel-members/ann/cm1abc-',
    )
    expect(imageSlotOf('releases/ann/r1/artwork-abc12345.png')).toBe('releases/ann/r1/artwork-')
    expect(imageSlotOf('releases/ann/r1/t1-abc12345.flac')).toBeNull()
    expect(imageSlotOf('posts/ann/p1/image-abc12345.png')).toBeNull()
    expect(imageSlotOf('media/ann/abcdefghij.png')).toBeNull()
  })
})
