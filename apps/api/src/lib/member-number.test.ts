// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { prisma } from '@tahti/db'
import { assignMemberNumber } from './member-number.js'
import { hashPassword } from './password.js'

const PREFIX = 'lib-mnum-'

async function makeUser(suffix: string, memberNumber?: number) {
  return prisma.user.create({
    data: {
      email: `${PREFIX}${suffix}@example.com`,
      passwordHash: await hashPassword('x'),
      username: `${PREFIX}${suffix}`,
      displayName: suffix,
      emailVerifiedAt: new Date(),
      memberNumber,
    },
  })
}

describe('assignMemberNumber', () => {
  beforeAll(async () => {
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
  })

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
  })

  it('keeps the number a user already has', async () => {
    const user = await makeUser('kept')
    const number = await prisma.$transaction(async (tx) => {
      const first = await assignMemberNumber(tx, null)
      await tx.user.update({ where: { id: user.id }, data: { memberNumber: first } })
      return assignMemberNumber(tx, first)
    })
    const stored = await prisma.user.findUnique({ where: { id: user.id } })
    expect(number).toBe(stored?.memberNumber)
  })

  it('gives concurrent activations different numbers', async () => {
    const users = await Promise.all(['a', 'b', 'c', 'd'].map((s) => makeUser(`par-${s}`)))
    const numbers = await Promise.all(
      users.map((user) =>
        prisma.$transaction(async (tx) => {
          const memberNumber = await assignMemberNumber(tx, null)
          await tx.user.update({ where: { id: user.id }, data: { memberNumber } })
          return memberNumber
        }),
      ),
    )
    expect(new Set(numbers).size).toBe(users.length)
  })
})
