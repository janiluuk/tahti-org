// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it, vi } from 'vitest'

const { add } = vi.hoisted(() => ({ add: vi.fn() }))
vi.mock('./queue.js', () => ({ mediaQueue: { add } }))

import { enqueueEventImportNow } from './event-import-queue.js'

describe('enqueueEventImportNow', () => {
  it('shares one job id within ten minutes', async () => {
    const first = await enqueueEventImportNow(new Date('2026-12-04T12:01:00Z'))
    const second = await enqueueEventImportNow(new Date('2026-12-04T12:09:59Z'))
    const later = await enqueueEventImportNow(new Date('2026-12-04T12:10:00Z'))
    expect(first).toBe(second)
    expect(later).not.toBe(first)
    expect(add).toHaveBeenCalledWith('import-helsinki-music-events', {}, { jobId: first })
  })
})
