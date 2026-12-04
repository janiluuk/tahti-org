// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const repo = (file: string) => readFileSync(join(__dirname, '../../..', file), 'utf8')

describe('stack logging never depends on Loki being up', () => {
  it('uses no Docker Loki driver; every service logs to rotated local files', () => {
    const compose = repo('infra/docker-compose.stack.yml')
    expect(compose).not.toMatch(/driver:\s*loki/)
    expect(compose).not.toContain('loki-url')
    expect(compose).toMatch(/driver: json-file\s+options:\s+max-size: 20m/)
  })

  it('ships logs with Alloy, and the production deploy runs it', () => {
    const compose = repo('infra/docker-compose.stack.yml')
    expect(compose).toContain('./stack/alloy-docker-logs.alloy:/etc/alloy/config.alloy:ro')
    expect(repo('infra/stack/alloy-docker-logs.alloy')).toContain('job = "tahti"')
    const deploy = repo('scripts/deploy_prod.sh')
    expect(deploy).toContain('--profile logs')
    expect(deploy).not.toContain('local-logs')
  })

  it('serialises compose runs on the host', () => {
    expect(repo('scripts/deploy_prod.sh')).toContain('flock -w 600 /srv/tahti/.compose.lock')
  })

  it('fails the deploy when critical containers or /health are down', () => {
    const deploy = repo('scripts/deploy_prod.sh')
    expect(deploy).toContain('ERROR: API failed health check after deploy')
    expect(deploy).toContain('critical containers running')
  })

  it('ships an ensure script that recovers Created/Exited stack', () => {
    const ensure = repo('scripts/ensure_prod_stack.sh')
    expect(ensure).toContain('--profile logs')
    expect(ensure).toContain('15011/health')
    expect(ensure).toContain('flock')
  })
})
