// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, vi, beforeEach } from 'vitest'

const { findMany, enqueueRightsScan } = vi.hoisted(() => ({
  findMany: vi.fn(),
  enqueueRightsScan: vi.fn(),
}))

vi.mock('@tahti/db', () => ({ prisma: { sound: { findMany } } }))
vi.mock('../lib/queue.js', () => ({ enqueueRightsScan }))

import { processSweepRightsChecksJob, RIGHTS_MAX_FAILED_SCANS } from './sweep-rights-checks.js'

const old = new Date(Date.now() - 60 * 60 * 1000)
const error = { outcome: 'ERROR', createdAt: old }

beforeEach(() => {
  vi.clearAllMocks()
})

describe('processSweepRightsChecksJob', () => {
  it('scans again a held track whose scan failed or never ran', async () => {
    findMany.mockResolvedValue([
      { id: 'failed', rightsChecks: [error] },
      { id: 'never', rightsChecks: [] },
    ])
    expect(await processSweepRightsChecksJob()).toEqual({ rescanned: 2 })
    expect(enqueueRightsScan).toHaveBeenCalledWith('SOUND', 'failed')
    expect(enqueueRightsScan).toHaveBeenCalledWith('SOUND', 'never')
  })

  it('leaves a track to the board after repeated failures', async () => {
    findMany.mockResolvedValue([
      { id: 'stuck', rightsChecks: Array.from({ length: RIGHTS_MAX_FAILED_SCANS }, () => error) },
      { id: 'recent', rightsChecks: [{ outcome: 'ERROR', createdAt: new Date() }] },
    ])
    expect(await processSweepRightsChecksJob()).toEqual({ rescanned: 0 })
  })
})
