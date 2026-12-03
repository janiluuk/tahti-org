// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>
/**
 * Dry-run what Admin → Selects → Fill rotation → Replace would do:
 * list curated rotation size and how many READY public Selects tracks exist.
 *
 *   tsx apps/api/scripts/selects-fill-rotation-dry-run.ts
 */

import { prisma } from '@tahti/db'
import { TAHTI_SELECTS_SLUG } from '@tahti/shared'

async function main() {
  const channel = await prisma.channel.findUnique({
    where: { slug: TAHTI_SELECTS_SLUG },
    select: { id: true, slug: true },
  })
  if (!channel) throw new Error('Tahti Selects channel missing')

  const [rotation, ready] = await Promise.all([
    prisma.curatedRotationItem.count({ where: { channelId: channel.id } }),
    prisma.sound.count({
      where: {
        channelId: channel.id,
        status: 'READY',
        isPublic: true,
        OR: [{ mp3Key: { not: null } }, { flacKey: { not: null } }],
      },
    }),
  ])

  console.log(
    JSON.stringify(
      {
        dryRun: true,
        channel: channel.slug,
        curatedRotationItems: rotation,
        readyPublicTracks: ready,
        note: 'Apply Fill rotation → Replace from Admin → Selects on production after reviewing these counts.',
      },
      null,
      2,
    ),
  )
}

main()
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
