// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>
/**
 * Retag HEARTHIS_EMBED sounds so Type → DJ set matches set-length audio:
 * duration >= 15 min → DJ_SET, shorter → TRACK.
 *
 * Picks up leftover contentType EMBED rows and long embeds that were stored
 * as TRACK (the previous import default for many rows).
 *
 * Dry run by default. Scope with an optional username (default: yaniho);
 * pass --all to retag every channel.
 *
 *   tsx apps/api/scripts/backfill-hearthis-embed-content-type.ts [username]
 *   tsx apps/api/scripts/backfill-hearthis-embed-content-type.ts yaniho --apply
 *   tsx apps/api/scripts/backfill-hearthis-embed-content-type.ts --all --apply
 */

import { prisma } from '@tahti/db'
import { contentTypeForHearthisEmbed, DJ_SET_MIN_DURATION_SEC } from '@tahti/shared'

const USAGE = 'Usage: tsx backfill-hearthis-embed-content-type.ts [username|--all] [--apply]'

function parseArgs(argv: string[]) {
  const args = {
    username: 'yaniho' as string | null,
    all: false,
    apply: false,
  }
  for (const arg of argv) {
    if (arg === '--apply') args.apply = true
    else if (arg === '--all') {
      args.all = true
      args.username = null
    } else if (arg.startsWith('-')) throw new Error(`Unknown option ${arg}\n${USAGE}`)
    else args.username = arg
  }
  return args
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const channelFilter = args.all
    ? {}
    : {
        channel: {
          OR: [{ slug: args.username! }, { user: { username: args.username! } }],
        },
      }

  const rows = await prisma.sound.findMany({
    where: {
      source: 'HEARTHIS_EMBED',
      OR: [
        { contentType: 'EMBED' },
        {
          contentType: 'TRACK',
          durationSec: { gte: DJ_SET_MIN_DURATION_SEC },
        },
      ],
      ...channelFilter,
    },
    select: {
      id: true,
      title: true,
      durationSec: true,
      contentType: true,
      channel: { select: { slug: true } },
    },
    orderBy: { createdAt: 'asc' },
  })

  const plan = rows
    .map((row) => {
      const next = contentTypeForHearthisEmbed(row.durationSec ?? 0)
      return {
        id: row.id,
        title: row.title,
        channel: row.channel.slug,
        durationSec: row.durationSec,
        from: row.contentType,
        to: next,
      }
    })
    .filter((row) => row.from !== row.to)

  const djSets = plan.filter((p) => p.to === 'DJ_SET').length
  const tracks = plan.filter((p) => p.to === 'TRACK').length
  console.log(
    JSON.stringify(
      {
        dryRun: !args.apply,
        scope: args.all ? 'all' : args.username,
        thresholdSec: DJ_SET_MIN_DURATION_SEC,
        total: plan.length,
        djSets,
        tracks,
        samples: plan.slice(0, 20),
      },
      null,
      2,
    ),
  )

  if (!args.apply) {
    console.log('DRY RUN: nothing written. Add --apply to write.')
    return
  }

  let updated = 0
  for (const item of plan) {
    await prisma.sound.update({
      where: { id: item.id },
      data: { contentType: item.to },
    })
    updated += 1
  }
  console.log(`Updated ${updated} sounds.`)
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
