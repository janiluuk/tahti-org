// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@tahti/db'
import { versionRightsBlock } from './rights-gate.js'

function prismaWith(rows: Array<Record<string, unknown>>) {
  return {
    rightsCheck: { findMany: vi.fn().mockResolvedValue(rows) },
  } as unknown as PrismaClient
}

const fresh = { id: 'v2', createdAt: new Date('2026-12-20T00:00:00Z'), durationSec: 240 }
const row = (extra: Record<string, unknown>) => ({
  subjectId: 'v2',
  outcome: 'CLEAN',
  blocking: false,
  clearedAt: null,
  ...extra,
})

describe('versionRightsBlock', () => {
  it('waits for the check before new audio can go live', async () => {
    expect(await versionRightsBlock(prismaWith([]), fresh, 'TRACK')).toBe('checking')
    expect(await versionRightsBlock(prismaWith([row({ outcome: 'ERROR' })]), fresh, 'TRACK')).toBe(
      'checking',
    )
  })

  it('holds a version that matched, until the board clears it', async () => {
    expect(
      await versionRightsBlock(
        prismaWith([row({ outcome: 'MATCH', blocking: true })]),
        fresh,
        'TRACK',
      ),
    ).toBe('held')
    expect(
      await versionRightsBlock(
        prismaWith([row({ outcome: 'MATCH', blocking: true, clearedAt: new Date() })]),
        fresh,
        'TRACK',
      ),
    ).toBeNull()
  })

  it('does not gate long sets or versions from before the check existed', async () => {
    expect(
      await versionRightsBlock(prismaWith([]), { ...fresh, durationSec: 3600 }, 'DJ_SET'),
    ).toBeNull()
    expect(
      await versionRightsBlock(
        prismaWith([]),
        { ...fresh, createdAt: new Date('2026-06-01') },
        'TRACK',
      ),
    ).toBeNull()
  })
})
