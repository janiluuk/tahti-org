#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>
//
// Count READY release tracks missing peaks; optionally enqueue backfill.
// Usage: DATABASE_URL=... REDIS_URL=... node scripts/release-track-peaks-gap-audit.mjs
//   [--slug <channel-or-username>] [--enqueue] [--smart-link <slug>]
import { PrismaClient, Prisma } from '@tahti/db'
import { Queue } from 'bullmq'
import { clearFinishedJob } from '@tahti/shared'

const args = process.argv.slice(2)
const slugIdx = args.indexOf('--slug')
const slug = slugIdx >= 0 ? args[slugIdx + 1] : null
const smartIdx = args.indexOf('--smart-link')
const smartLink = smartIdx >= 0 ? args[smartIdx + 1] : null
const enqueue = args.includes('--enqueue')
const BATCH = 48
const JOB = 'backfill-release-track-peaks'

const prisma = new PrismaClient()
const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379'

async function main() {
  let userId = null
  if (slug) {
    const user =
      (await prisma.user.findUnique({
        where: { username: slug },
        select: { id: true, username: true },
      })) ??
      (await prisma.channel
        .findUnique({
          where: { slug },
          select: { userId: true, slug: true, user: { select: { username: true } } },
        })
        .then((c) =>
          c ? { id: c.userId, username: c.user.username, channelSlug: c.slug } : null,
        ))
    if (!user) {
      console.error(`user/channel not found: ${slug}`)
      process.exit(1)
    }
    userId = user.id
  }

  const releaseFilter = {
    ...(userId ? { userId } : {}),
    ...(smartLink ? { smartLinkSlug: smartLink } : {}),
    state: 'PUBLISHED',
  }

  const where = {
    status: 'READY',
    peaks: { equals: Prisma.DbNull },
    OR: [
      { flacKey: { not: null } },
      { sourceKey: { not: null } },
      { streamKey: { not: null } },
    ],
    release: releaseFilter,
  }

  const total = await prisma.releaseTrack.count({ where })
  const sample = await prisma.releaseTrack.findMany({
    where,
    select: {
      id: true,
      title: true,
      release: { select: { title: true, smartLinkSlug: true } },
    },
    take: 10,
    orderBy: { createdAt: 'asc' },
  })

  console.log(
    JSON.stringify(
      {
        slug: slug ?? null,
        smartLink: smartLink ?? null,
        missingReleaseTrackPeaks: total,
        sample,
        enqueue: enqueue ? 'will enqueue up to batch' : false,
      },
      null,
      2,
    ),
  )

  if (!enqueue || total === 0) return

  const items = await prisma.releaseTrack.findMany({
    where,
    select: { id: true },
    take: BATCH,
    orderBy: { createdAt: 'asc' },
  })
  const connection = {
    host: new URL(REDIS_URL).hostname,
    port: parseInt(new URL(REDIS_URL).port || '6379', 10),
  }
  const queue = new Queue('media', {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: { count: 500 },
      removeOnFail: { count: 1000 },
    },
  })
  try {
    for (const item of items) {
      const jobId = `${JOB}-${item.id}`
      await clearFinishedJob(queue, jobId)
      await queue.add(JOB, { trackId: item.id }, { jobId, removeOnComplete: true })
    }
  } finally {
    await queue.close()
  }
  console.log(`enqueued ${items.length}`)
}

main()
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
