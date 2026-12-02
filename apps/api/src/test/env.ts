// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

// Runs before any app modules load in Vitest (via setupFiles), so config.ts
// and the shared Prisma client pick up the per-worker DATABASE_URL set here.

import { inject } from 'vitest'
import {
  DEFAULT_TEST_DATABASE_URL,
  ensureWorkerDatabase,
  withDatabase,
  workerDatabaseName,
} from './worker-db.js'

process.env.RTMP_KEY_ENC_KEY = 'de00000000000000000000000000000000000000000000000000000000000000'

const template = inject('tahtiTestDbTemplate')
if (template) {
  // A worker runs many test files; keep the original URL so later files
  // don't derive `<db>_w1_w1`, and clone only once per worker.
  const baseUrl = (process.env.TAHTI_TEST_BASE_DATABASE_URL ??=
    process.env.DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL)
  const poolId = process.env.VITEST_POOL_ID ?? '1'
  process.env.DATABASE_URL = withDatabase(baseUrl, workerDatabaseName(baseUrl, poolId))
  const marker = `${template}:${poolId}`
  if (process.env.TAHTI_TEST_WORKER_DB !== marker) {
    await ensureWorkerDatabase(baseUrl, template, poolId)
    process.env.TAHTI_TEST_WORKER_DB = marker
  }
}
