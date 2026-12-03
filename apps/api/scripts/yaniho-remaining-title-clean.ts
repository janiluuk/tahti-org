// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>
/**
 * Cleans the album-form titles `clean-album-track-titles.ts` leaves on
 * purpose: uploads still named "Artist - Album - NN - Title" that sit outside
 * their album (an older upload in Sets / Tracks, a second upload of a track,
 * or one that is not READY). Only the sound's title changes; collections and
 * positions are never touched. A title that another sound of the artist
 * already has is skipped unless --include-duplicates is given.
 *
 * Dry run by default: prints old -> new title per sound and writes a JSON
 * backup. --apply writes. The backup is the same shape as the album-title
 * cleaner's, so its --restore undoes this too:
 *   tsx clean-album-track-titles.ts --restore <backup.json> [--apply]
 *
 * Run (stack):
 *   docker compose exec -T api tsx apps/api/scripts/yaniho-remaining-title-clean.ts [username] [--include-duplicates] [--backup <file>]
 *   docker compose exec -T api tsx apps/api/scripts/yaniho-remaining-title-clean.ts [username] --backup <file> --apply
 */

import { writeFileSync } from 'node:fs'
import { prisma } from '@tahti/db'
import {
  applyStrayTitleClean,
  describeStrayTitlePlan,
  planStrayTitleClean,
  rowsToRename,
  strayBackup,
} from '../src/lib/stray-album-titles.js'

const USAGE =
  'Usage: tsx yaniho-remaining-title-clean.ts [username] [--include-duplicates] [--backup <file>] [--apply]'

function parseArgs(argv: string[]) {
  const args = {
    username: 'yaniho',
    apply: false,
    includeDuplicates: false,
    backup: null as string | null,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--apply') args.apply = true
    else if (arg === '--include-duplicates') args.includeDuplicates = true
    else if (arg === '--backup') {
      const value = argv[++i]
      if (!value) throw new Error(`--backup needs a file\n${USAGE}`)
      args.backup = value
    } else if (arg.startsWith('-')) throw new Error(`Unknown option ${arg}\n${USAGE}`)
    else args.username = arg
  }
  return args
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const options = { includeDuplicates: args.includeDuplicates }
  const plan = await planStrayTitleClean(prisma, args.username)
  for (const line of describeStrayTitlePlan(plan, options)) console.log(line)
  if (rowsToRename(plan, options).length === 0) return

  const backupFile =
    args.backup ??
    `stray-album-titles-${plan.username}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
  writeFileSync(backupFile, `${JSON.stringify(strayBackup(plan, options), null, 2)}\n`)
  console.log(`\nBackup of current titles: ${backupFile}`)

  if (!args.apply) {
    console.log('DRY RUN: nothing written. Add --apply to write.')
    return
  }
  const result = await applyStrayTitleClean(prisma, plan, options)
  console.log(`Renamed ${result.renamed.length} sounds.`)
  for (const skipped of result.skipped) console.log(`Skipped ${skipped}`)
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
