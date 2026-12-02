// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { GlobalSetupContext } from 'vitest/node'
import {
  DEFAULT_TEST_DATABASE_URL,
  dropWorkerDatabases,
  perWorkerDbEnabled,
  prepareTemplate,
} from './worker-db.js'

declare module 'vitest' {
  export interface ProvidedContext {
    /** Template database each worker clones, or null when workers share one
     * database (`TAHTI_TEST_DB_PER_WORKER=0`). */
    tahtiTestDbTemplate: string | null
  }
}

export default async function setup({ provide }: GlobalSetupContext) {
  if (!perWorkerDbEnabled()) {
    provide('tahtiTestDbTemplate', null)
    return
  }
  const baseUrl = process.env.DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL
  provide('tahtiTestDbTemplate', await prepareTemplate(baseUrl))
  return () => dropWorkerDatabases(baseUrl)
}
