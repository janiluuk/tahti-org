// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/minio.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/minio.js')>()),
  presignedGetUrl: vi.fn(async (key: string) => `https://minio.test/${key}`),
}))

import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const PREFIX = 'quarterly-reports-route-'

describe('GET /api/v1/governance/quarterly-reports', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let memberCookie: string
  let listenerCookie: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const board = await createTestArtist(prisma, {
      email: `${PREFIX}board@example.com`,
      username: `${PREFIX}board`,
      displayName: 'Board Chair',
      isBoard: true,
      isMember: true,
    })
    const listener = await createTestArtist(prisma, {
      email: `${PREFIX}listener@example.com`,
      username: `${PREFIX}listener`,
    })
    memberCookie = await sessionCookieFor(prisma, board.id)
    listenerCookie = await sessionCookieFor(prisma, listener.id)
    await prisma.featureRequestQuarterlyReport.deleteMany({ where: { year: 2099 } })
    await prisma.featureRequestQuarterlyReport.createMany({
      data: [1, 3, 2].map((quarter) => ({
        year: 2099,
        quarter,
        storageKey: `reports/2099-q${quarter}.pdf`,
        generatedById: board.id,
      })),
    })
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('is for members only', async () => {
    const anon = await app.inject({ method: 'GET', url: '/api/v1/governance/quarterly-reports' })
    expect(anon.statusCode).toBe(401)
    const listener = await app.inject({
      method: 'GET',
      url: '/api/v1/governance/quarterly-reports',
      headers: { cookie: listenerCookie },
    })
    expect(listener.statusCode).toBe(403)
  })

  it('lists the newest quarters first with who made them and a download link', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/governance/quarterly-reports',
      headers: { cookie: memberCookie },
    })
    expect(res.statusCode).toBe(200)
    const reports = (res.json() as Array<{ year: number; quarter: number }>).filter(
      (r) => r.year === 2099,
    )
    expect(reports.map((r) => r.quarter)).toEqual([3, 2, 1])
    expect(reports[0]).toMatchObject({
      generatedByDisplayName: 'Board Chair',
      downloadUrl: 'https://minio.test/reports/2099-q3.pdf',
    })
  })
})
