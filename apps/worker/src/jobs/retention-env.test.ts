// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const compose = readFileSync(join(here, '../../../../infra/docker-compose.stack.yml'), 'utf8')

function retentionEnvNames(): string[] {
  const names = new Set<string>()
  for (const file of readdirSync(here)) {
    if (!file.endsWith('-retention.ts')) continue
    const src = readFileSync(join(here, file), 'utf8')
    for (const m of src.matchAll(
      /(?:env\.|')([A-Z][A-Z_]*_(?:RETENTION_DAYS|GRACE_DAYS|RETENTION_APPLY))\b/g,
    )) {
      names.add(m[1]!)
    }
  }
  return [...names].sort()
}

describe('retention env reaches the stack containers', () => {
  it('finds the retention settings the worker reads', () => {
    expect(retentionEnvNames()).toEqual(
      expect.arrayContaining(['CRON_RUN_RETENTION_DAYS', 'EVENT_RETENTION_APPLY']),
    )
  })

  it.each(retentionEnvNames())('%s is passed through x-app-env', (name) => {
    expect(compose).toContain(`  ${name}: \${${name}:-}`)
  })
})
