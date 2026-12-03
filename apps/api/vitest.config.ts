// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { defineConfig } from 'vitest/config'
import { perWorkerDbEnabled } from './src/test/worker-db.js'

export default defineConfig({
  test: {
    // Each worker gets its own cloned database (src/test/worker-db.ts), so
    // files run in parallel. With TAHTI_TEST_DB_PER_WORKER=0 they share one
    // database and must run one at a time.
    fileParallelism: perWorkerDbEnabled(),
    globalSetup: ['src/test/global-setup.ts'],
    environment: 'node',
    setupFiles: ['src/test/env.ts', 'src/test/setup.ts'],
    env: {
      // Fall back to dev DB when DATABASE_URL is not set in the environment.
      // CI overrides this via workflow-level env vars.
      DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://tahti:tahti_dev@localhost:5432/tahti',
      // Valid 32-byte hex key (invalid values in the shell env break RTMP target tests).
      RTMP_KEY_ENC_KEY: 'de00000000000000000000000000000000000000000000000000000000000000',
    },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/test/**'],
      // Thresholds tracked in docs/testing.md; enable in CI when PLAT coverage gate lands.
    },
  },
})
