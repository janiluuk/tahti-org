// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it, vi } from 'vitest'
import {
  sameShow,
  upsertExternalEvents,
  type ExternalEventFields,
} from './external-event-upsert.js'

const NOW = new Date('2026-12-12T10:00:00Z')
const AT = new Date('2026-12-20T18:00:00Z')

const fields = (overrides: Partial<ExternalEventFields> = {}): ExternalEventFields => ({
  title: 'Carbon Based - The End',
  description: '',
  place: 'Wanha mestari',
  location: 'Lahti',
  eventUrl: 'https://biletti.fi/e/carbon',
  ticketUrl: 'https://biletti.fi/e/carbon',
  imageUrl: null,
  startAt: AT,
  endAt: null,
  ticketStatus: 'SOLD_OUT',
  ticketSaleStartsAt: null,
  ...overrides,
})

function prismaWith(upcoming: unknown[]) {
  return {
    user: { findMany: vi.fn().mockResolvedValue([]) },
    artistEvent: {
      findMany: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce(upcoming),
      create: vi.fn().mockResolvedValue({ id: 'new' }),
      update: vi.fn(),
    },
  }
}

describe('sameShow', () => {
  it('matches the same title that night, or the same place with one title inside the other', () => {
    const row = { title: 'Carbon Based - The End', place: 'Wanha Mestari', startAt: AT }
    expect(sameShow(row, fields({ title: 'carbon based  - the end', place: 'Elsewhere' }))).toBe(
      true,
    )
    expect(sameShow(row, fields({ title: 'Carbon Based - The End, Lahti' }))).toBe(true)
    expect(sameShow(row, fields({ title: 'Carbon Based - The End, Lahti', place: 'Other' }))).toBe(
      false,
    )
    expect(sameShow(row, fields({ startAt: new Date('2026-12-21T18:00:00Z') }))).toBe(false)
  })
})

describe('upsertExternalEvents merging', () => {
  it('adds a ticket seller’s state to the show another source already listed', async () => {
    const prisma = prismaWith([
      {
        id: 'klubitus-row',
        title: 'Carbon Based - The End',
        place: 'Wanha mestari',
        startAt: AT,
        ticketUrl: null,
        externalSource: 'klubitus',
      },
    ])
    const result = await upsertExternalEvents(
      prisma as never,
      'host',
      'biletti',
      [
        {
          id: 'b1',
          fields: fields({
            title: 'Carbon Based - The End, Lahti',
            priceText: '22 €',
            isFree: false,
          }),
        },
      ],
      NOW,
    )
    expect(result).toMatchObject({ imported: 0, merged: 1 })
    expect(prisma.artistEvent.create).not.toHaveBeenCalled()
    expect(prisma.artistEvent.update).toHaveBeenCalledWith({
      where: { id: 'klubitus-row' },
      data: {
        ticketStatus: 'SOLD_OUT',
        ticketSaleStartsAt: null,
        ticketUrl: 'https://biletti.fi/e/carbon',
        priceText: '22 €',
        isFree: false,
      },
    })
  })

  it('never touches an artist’s own event, only skips the duplicate', async () => {
    const prisma = prismaWith([
      {
        id: 'artist-row',
        title: 'Carbon Based - The End',
        place: 'Wanha mestari',
        startAt: AT,
        ticketUrl: null,
        externalSource: null,
      },
    ])
    const result = await upsertExternalEvents(
      prisma as never,
      'host',
      'biletti',
      [{ id: 'b1', fields: fields() }],
      NOW,
    )
    expect(result).toMatchObject({ skipped: 1, merged: 0 })
    expect(prisma.artistEvent.update).not.toHaveBeenCalled()
  })
})
