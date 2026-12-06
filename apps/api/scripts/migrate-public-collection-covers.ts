// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>
/**
 * Copy covers of public collections from `collections/…` onto
 * `public-collection-covers/…` and update coverKey (dry-run by default).
 *
 *   tsx apps/api/scripts/migrate-public-collection-covers.ts --dry-run
 *   tsx apps/api/scripts/migrate-public-collection-covers.ts --limit 50
 *   tsx apps/api/scripts/migrate-public-collection-covers.ts --apply --limit 50
 */

import { CopyObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3'
import { prisma } from '@tahti/db'
import { renditionKey } from '@tahti/images'
import { PUBLIC_COLLECTION_COVER_PREFIX, collectionCoverKey } from '../src/lib/collection-cover.js'
import { config } from '../src/config.js'
import { s3 } from '../src/lib/minio.js'
import { THUMB_WIDTH } from '../src/lib/image-thumb.js'

function parseArgs(argv: string[]) {
  let dryRun = true
  let limit = 100
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--apply') dryRun = false
    if (arg === '--dry-run') dryRun = true
    if (arg === '--limit') {
      const n = Number(argv[++i])
      if (Number.isFinite(n) && n >= 0) limit = Math.floor(n)
    }
  }
  return { dryRun, limit }
}

async function objectExists(key: string): Promise<boolean> {
  try {
    await s3.send(new HeadObjectCommand({ Bucket: config.minio.bucket, Key: key }))
    return true
  } catch {
    return false
  }
}

async function copyKey(
  sourceKey: string,
  destKey: string,
): Promise<'copied' | 'exists' | 'missing'> {
  if (!(await objectExists(sourceKey))) return 'missing'
  if (await objectExists(destKey)) return 'exists'
  await s3.send(
    new CopyObjectCommand({
      Bucket: config.minio.bucket,
      Key: destKey,
      CopySource: `${config.minio.bucket}/${sourceKey}`,
      MetadataDirective: 'COPY',
    }),
  )
  return 'copied'
}

function publicDestKey(ownerUsername: string, slug: string, sourceKey: string): string {
  const file = sourceKey.split('/').pop() || 'cover'
  return `${PUBLIC_COLLECTION_COVER_PREFIX}${ownerUsername}/${slug}/${file}`
}

async function main() {
  const { dryRun, limit } = parseArgs(process.argv.slice(2))
  const rows = await prisma.collection.findMany({
    where: {
      isPublic: true,
      OR: [{ coverKey: { not: null } }, { coverUrl: { not: null } }],
    },
    take: limit === 0 ? undefined : limit,
    orderBy: { updatedAt: 'asc' },
    select: {
      id: true,
      slug: true,
      coverKey: true,
      coverUrl: true,
      user: { select: { username: true } },
    },
  })

  const summary = {
    dryRun,
    scanned: rows.length,
    alreadyPublic: 0,
    wouldMigrate: 0,
    migrated: 0,
    missingSource: 0,
    skippedExternal: 0,
    errors: [] as string[],
  }

  for (const row of rows) {
    const sourceKey = collectionCoverKey(row)
    if (!sourceKey) {
      summary.skippedExternal++
      continue
    }
    if (sourceKey.startsWith(PUBLIC_COLLECTION_COVER_PREFIX)) {
      summary.alreadyPublic++
      continue
    }
    if (!sourceKey.startsWith('collections/')) {
      summary.skippedExternal++
      continue
    }

    const destKey = publicDestKey(row.user.username, row.slug, sourceKey)
    const thumbSource = renditionKey(sourceKey, THUMB_WIDTH)
    const thumbDest = renditionKey(destKey, THUMB_WIDTH)
    summary.wouldMigrate++

    if (dryRun) continue

    try {
      const coverCopy = await copyKey(sourceKey, destKey)
      if (coverCopy === 'missing') {
        summary.missingSource++
        continue
      }
      await copyKey(thumbSource, thumbDest).catch(() => 'missing')
      await prisma.collection.update({
        where: { id: row.id },
        data: { coverKey: destKey },
      })
      summary.migrated++
    } catch (err) {
      summary.errors.push(`${row.slug}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  console.log(JSON.stringify(summary, null, 2))
  await prisma.$disconnect()
}

main().catch(async (err) => {
  console.error(err)
  await prisma.$disconnect()
  process.exit(1)
})
