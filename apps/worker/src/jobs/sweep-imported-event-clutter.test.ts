// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@tahti/db'
import { processSweepImportedEventClutterJob } from './sweep-imported-event-clutter.js'

function prismaWith(rows: { id: string; title: string; place: string; description: string }[]) {
  const findMany = vi.fn().mockResolvedValue(rows)
  const deleteMany = vi
    .fn()
    .mockImplementation(({ where }) => Promise.resolve({ count: where.id.in.length }))
  return {
    prisma: { artistEvent: { findMany, deleteMany } } as unknown as PrismaClient,
    findMany,
    deleteMany,
  }
}

const NOW = new Date('2026-12-16T10:00:00Z')

describe('processSweepImportedEventClutterJob', () => {
  it('removes upcoming non-city imports the filter rejects and keeps the gigs', async () => {
    const { prisma, findMany, deleteMany } = prismaWith([
      { id: 'beer', title: 'Turku Craft Beer Festival', place: 'Turun VPK', description: '' },
      { id: 'kids', title: 'Lastenkonsertti', place: 'Kulttuuritalo', description: '' },
      {
        id: 'jazz',
        title: 'Towerin jazzlauantai at The Tower Wine and Craft Beer',
        place: 'The Tower Wine and Craft Beer',
        description: '',
      },
    ])

    const result = await processSweepImportedEventClutterJob(prisma, NOW)

    expect(result).toEqual({ checked: 3, removed: 2 })
    expect(deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['beer', 'kids'] } } })
    const where = findMany.mock.calls[0]![0].where
    expect(where.NOT).toEqual({ externalSource: { startsWith: 'linkedevents-' } })
    expect(where.startAt).toEqual({ gte: NOW })
    expect(where.comments).toEqual({ none: {} })
  })

  it('deletes nothing when every listing is music', async () => {
    const { prisma, deleteMany } = prismaWith([
      { id: 'club', title: 'HALLMARK - XMAS TRANCE SPECIAL', place: 'Kaiku', description: '' },
    ])
    expect(await processSweepImportedEventClutterJob(prisma, NOW)).toEqual({
      checked: 1,
      removed: 0,
    })
    expect(deleteMany).not.toHaveBeenCalled()
  })
})
