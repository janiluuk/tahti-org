// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const example = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '../../../../infra/stack.env.example'),
  'utf8',
)

describe('stack.env.example CSRF rollout', () => {
  it('documents off → report → enforce', () => {
    expect(example).toMatch(/CSRF_PROTECTION/)
    expect(example).toMatch(/off\s*->\s*report\s*->\s*enforce/)
  })
})
