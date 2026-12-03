// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>
/**
 * Copy shared mp3/flac keys for [BETA] channel Sound rows onto unique keys
 * under mp3/beta-sound/ so each archive item has its own object (still CC0
 * Selects audio; attribution stays in commentary).
 *
 *   DRY_RUN=1 tsx apps/api/scripts/dedupe-beta-sound-mp3s.ts
 *   ALLOW_BETA_SEED=1 tsx apps/api/scripts/dedupe-beta-sound-mp3s.ts
 */

import { CopyObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3'
import { prisma } from '@tahti/db'
import { s3 } from '../src/lib/minio.js'
import { config } from '../src/config.js'

const dryRun = process.env.DRY_RUN === '1' || process.env.ALLOW_BETA_SEED !== '1'

async function objectExists(key: string): Promise<boolean> {
  try {
    await s3.send(new HeadObjectCommand({ Bucket: config.minio.bucket, Key: key }))
    return true
  } catch {
    return false
  }
}

async function copyKey(sourceKey: string, destKey: string): Promise<void> {
  if (await objectExists(destKey)) return
  await s3.send(
    new CopyObjectCommand({
      Bucket: config.minio.bucket,
      Key: destKey,
      CopySource: `${config.minio.bucket}/${sourceKey}`,
      ContentType: destKey.endsWith('.flac') ? 'audio/flac' : 'audio/mpeg',
      MetadataDirective: 'REPLACE',
    }),
  )
}

async function main() {
  const rows = await prisma.sound.findMany({
    where: {
      mp3Key: { not: null },
      channel: { user: { displayName: { contains: '[BETA]' } } },
    },
    select: {
      id: true,
      title: true,
      mp3Key: true,
      flacKey: true,
      channel: { select: { slug: true } },
    },
    orderBy: { id: 'asc' },
  })

  const byKey = new Map<string, typeof rows>()
  for (const row of rows) {
    const key = row.mp3Key!
    const list = byKey.get(key) ?? []
    list.push(row)
    byKey.set(key, list)
  }

  const shared = [...byKey.entries()].filter(([, list]) => list.length > 1)
  console.log(
    `beta sounds=${rows.length} sharedKeys=${shared.length} dryRun=${dryRun ? 'yes' : 'no'}`,
  )

  let updated = 0
  for (const [sourceKey, list] of shared) {
    // Keep the first row on the shared Selects object; copy for the rest.
    for (const row of list.slice(1)) {
      const mp3Dest = `mp3/beta-sound/${row.channel.slug}/${row.id}.mp3`
      const flacDest = row.flacKey ? `flac/beta-sound/${row.channel.slug}/${row.id}.flac` : null
      console.log(`${row.channel.slug} ${row.title} -> ${mp3Dest}`)
      if (dryRun) continue
      await copyKey(sourceKey, mp3Dest)
      if (flacDest && row.flacKey) await copyKey(row.flacKey, flacDest)
      await prisma.sound.update({
        where: { id: row.id },
        data: {
          mp3Key: mp3Dest,
          ...(flacDest ? { flacKey: flacDest } : {}),
        },
      })
      updated++
    }
  }

  console.log(dryRun ? 'dry-run only; set ALLOW_BETA_SEED=1 to apply' : `updated ${updated}`)
}

main()
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
