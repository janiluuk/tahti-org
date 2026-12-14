// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import { notifyJobOutcome } from './job-notices.js'

function fakePrisma(uiLocale: string | null) {
  const create = vi.fn().mockResolvedValue({})
  return {
    create,
    prisma: {
      user: {
        findFirst: vi.fn().mockResolvedValue({ id: 'u1', notifyStudioJobsInApp: true, uiLocale }),
      },
      notification: { create },
    } as unknown as PrismaClient,
  }
}

const job = {
  userId: 'u1',
  outcome: 'done' as const,
  title: '"Night" is ready',
  body: 'It is live on your channel.',
  fi: { title: '"Night" on valmis', body: 'Se on julkaistu kanavallasi.' },
  url: '/studio/sounds/s1',
}

describe('notifyJobOutcome', () => {
  it('writes in Finnish to a Finnish owner', async () => {
    const { prisma, create } = fakePrisma('fi')
    await notifyJobOutcome(prisma, job)
    expect(create.mock.calls[0]![0].data).toMatchObject({
      title: '"Night" on valmis',
      body: 'Se on julkaistu kanavallasi.',
    })
  })

  it('keeps English otherwise', async () => {
    const { prisma, create } = fakePrisma(null)
    await notifyJobOutcome(prisma, job)
    expect(create.mock.calls[0]![0].data).toMatchObject({ title: '"Night" is ready' })
  })
})
