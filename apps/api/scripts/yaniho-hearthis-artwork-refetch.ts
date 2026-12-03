// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>
/**
 * Re-fetches hearthis.at artwork for an artist's hearthis embeds that still
 * show a preset (or no) banner because the import predates the artwork copy.
 * Only sounds with an `embedSourceUrl` and a placeholder banner are touched;
 * real covers are never replaced.
 *
 * Dry run by default: prints old -> new banner per sound. --apply writes
 * `bannerUrl` and re-runs nothing else.
 *
 * Run (stack):
 *   docker compose exec -T api tsx apps/api/scripts/yaniho-hearthis-artwork-refetch.ts [username]
 *   docker compose exec -T api tsx apps/api/scripts/yaniho-hearthis-artwork-refetch.ts [username] --apply
 */

import { prisma } from '@tahti/db'
import { createHearthisClient, hearthisTrackArtworkUrl } from '@tahti/hearthis'
import { planArtworkRefetch, type RefetchCandidate } from '../src/lib/hearthis-artwork-refetch.js'

function parseArgs(argv: string[]) {
  const args = { username: 'yaniho', apply: false }
  for (const arg of argv) {
    if (arg === '--apply') args.apply = true
    else if (arg.startsWith('-')) {
      throw new Error(
        `Unknown option ${arg}\nUsage: tsx yaniho-hearthis-artwork-refetch.ts [username] [--apply]`,
      )
    } else args.username = arg
  }
  return args
}

async function main() {
  const { username, apply } = parseArgs(process.argv.slice(2))
  const hearthis = createHearthisClient()

  const sounds = await prisma.sound.findMany({
    where: {
      embedSourceUrl: { not: null },
      channel: { user: { username } },
    },
    select: { id: true, title: true, bannerUrl: true, embedSourceUrl: true },
    orderBy: { createdAt: 'asc' },
  })
  const candidates: RefetchCandidate[] = sounds

  const artworkBySoundId = new Map<string, string | null>()
  for (const sound of candidates) {
    try {
      const track = await hearthis.getTrackByUrl(sound.embedSourceUrl!)
      artworkBySoundId.set(sound.id, hearthisTrackArtworkUrl(track))
    } catch (err) {
      console.warn(
        `lookup failed for "${sound.title}": ${err instanceof Error ? err.message : err}`,
      )
      artworkBySoundId.set(sound.id, null)
    }
  }

  const { updates, skipped } = planArtworkRefetch(candidates, artworkBySoundId)
  console.log(`@${username}: ${candidates.length} hearthis embeds, ${updates.length} to update`)
  for (const row of updates) {
    console.log(`  ${row.soundId} "${row.title}": ${row.from ?? '(none)'} -> ${row.to}`)
  }
  for (const title of skipped) console.log(`  no hearthis.at artwork for "${title}"`)

  if (!apply) {
    console.log('Dry run. Re-run with --apply to write.')
    return
  }
  for (const row of updates) {
    await prisma.sound.update({ where: { id: row.soundId }, data: { bannerUrl: row.to } })
  }
  console.log(`Updated ${updates.length} sounds.`)
}

main()
  .catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
