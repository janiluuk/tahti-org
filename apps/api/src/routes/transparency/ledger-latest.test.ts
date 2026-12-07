// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'

const MARK = 'ledger-latest-route-'

describe('GET /api/v1/transparency/ledger/latest', () => {
  let app: Awaited<ReturnType<typeof buildApp>>

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    const future = Date.now() + 365 * 86_400_000
    await prisma.ledgerEntry.createMany({
      data: Array.from({ length: 6 }, (_, i) => ({
        category: 'REVENUE_DONATION' as const,
        amountCents: BigInt(1000 + i),
        description: `${MARK}${i}`,
        periodStart: new Date(future),
        periodEnd: new Date(future),
        createdAt: new Date(future + i * 1000),
        createdBy: 'test',
      })),
    })
  })

  afterAll(async () => {
    await app.close()
  })

  it('is public and lists the five newest entries with amounts as strings', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/transparency/ledger/latest' })
    expect(res.statusCode).toBe(200)
    const entries = res.json() as Array<{
      description: string
      amountCents: string
      category: string
    }>
    expect(entries.map((e) => e.description)).toEqual([5, 4, 3, 2, 1].map((i) => `${MARK}${i}`))
    expect(entries[0]).toMatchObject({ amountCents: '1005', category: 'REVENUE_DONATION' })
    expect(entries[0]).not.toHaveProperty('createdBy')
  })
})
