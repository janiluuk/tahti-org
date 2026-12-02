// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { prisma as defaultPrisma, type PrismaClient } from '@tahti/db'
import { backgroundVideoKeyFromUrl } from '@tahti/shared'
import { MINIO_BUCKET } from './minio.js'

const VIDEO_SUFFIXES = ['.mp4', '.webm', '.mov', '.m4v']

function endsWithVideo<F extends string>(field: F) {
  return {
    OR: VIDEO_SUFFIXES.map((suffix) => ({
      [field]: { endsWith: suffix, mode: 'insensitive' as const },
    })) as Array<Record<F, { endsWith: string; mode: 'insensitive' }>>,
  }
}

type RefsDb = Pick<PrismaClient, 'channel' | 'collection' | 'sound' | 'user' | 'liveShowSeries'>

/**
 * Keys of stored videos that some row still shows as a background. Every
 * column that can hold a backdrop or background URL is read, image-only
 * ones included, so a video is never taken for unused because it sits in an
 * unexpected field.
 */
export async function referencedBackgroundVideoKeys(
  db: RefsDb = defaultPrisma,
  bucket: string = MINIO_BUCKET,
): Promise<Set<string>> {
  const [channels, collections, sounds, users, series] = await Promise.all([
    db.channel.findMany({
      where: {
        OR: [endsWithVideo('videoBackgroundUrl'), endsWithVideo('streamOverlayBackdropUrl')],
      },
      select: { videoBackgroundUrl: true, streamOverlayBackdropUrl: true },
    }),
    db.collection.findMany({
      where: { OR: [endsWithVideo('videoBackgroundUrl'), endsWithVideo('backdropUrl')] },
      select: { videoBackgroundUrl: true, backdropUrl: true },
    }),
    db.sound.findMany({
      where: { OR: [endsWithVideo('backgroundUrl'), endsWithVideo('bannerUrl')] },
      select: { backgroundUrl: true, bannerUrl: true },
    }),
    db.user.findMany({
      where: endsWithVideo('backdropUrl'),
      select: { backdropUrl: true },
    }),
    db.liveShowSeries.findMany({
      where: endsWithVideo('backdropUrl'),
      select: { backdropUrl: true },
    }),
  ])
  const urls = [
    ...channels.flatMap((c) => [c.videoBackgroundUrl, c.streamOverlayBackdropUrl]),
    ...collections.flatMap((c) => [c.videoBackgroundUrl, c.backdropUrl]),
    ...sounds.flatMap((s) => [s.backgroundUrl, s.bannerUrl]),
    ...users.map((u) => u.backdropUrl),
    ...series.map((s) => s.backdropUrl),
  ]
  const keys = new Set<string>()
  for (const url of urls) {
    const key = backgroundVideoKeyFromUrl(url, bucket)
    if (key) keys.add(key)
  }
  return keys
}
