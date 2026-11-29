// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>
/**
 * Enqueues the waveform job for READY sounds that have audio but no
 * track-row peaks. Re-running is safe: sounds with a pending job are skipped
 * and the job itself skips sounds that already have peaks.
 *
 * Run (start with --dry-run to see how many sounds are missing peaks):
 *   docker compose exec worker tsx apps/worker/src/scripts/backfill-row-peaks.ts --dry-run
 *   docker compose exec worker tsx apps/worker/src/scripts/backfill-row-peaks.ts --limit 500
 *
 * Options: --dry-run, --limit N (default 500, 0 = no cap), --batch N (default 100).
 */

import { Queue } from 'bullmq'
import { prisma } from '@tahti/db'
import { parseRowPeaksBackfillArgs, runRowPeaksBackfill } from '../lib/row-peaks-backfill.js'

async function main() {
  const options = parseRowPeaksBackfillArgs(process.argv.slice(2))
  const redisUrl = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379')
  const queue = options.dryRun
    ? null
    : new Queue('media', {
        connection: { host: redisUrl.hostname, port: parseInt(redisUrl.port || '6379', 10) },
      })
  try {
    const summary = await runRowPeaksBackfill(prisma, queue, options)
    console.log(JSON.stringify(summary, null, 2))
  } finally {
    await queue?.close()
    await prisma.$disconnect()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
