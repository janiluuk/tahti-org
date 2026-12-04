// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const infra = (file: string) => readFileSync(join(__dirname, '../../../infra', file), 'utf8')

function servicesWith(source: string, marker: string): string[] {
  const out: string[] = []
  let service: string | null = null
  for (const line of source.split('\n')) {
    const match = /^ {2}([a-z0-9-]+):\s*$/.exec(line)
    if (match) service = match[1]!
    if (service && line.includes(marker)) out.push(service)
  }
  return out.sort()
}

describe('infra/docker-compose.local-logs.yml', () => {
  it('moves every Loki-logged service to local logs', () => {
    const loki = servicesWith(infra('docker-compose.stack.yml'), 'logging: *loki-logging')
    const local = servicesWith(infra('docker-compose.local-logs.yml'), 'logging: *local-logging')
    expect(loki.length).toBeGreaterThan(0)
    expect(local).toEqual(loki)
  })

  it('is what the production deploy falls back to when Loki is down', () => {
    const deploy = readFileSync(join(__dirname, '../../../scripts/deploy_prod.sh'), 'utf8')
    expect(deploy).toContain('-f infra/docker-compose.local-logs.yml')
    expect(deploy).toContain('TAHTI_LOCAL_LOGS')
  })
})
