// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { prisma } from '@tahti/db'
import {
  DEFAULT_CHAT_REMOVED_RETENTION_DAYS,
  chatRemovedRetentionDays,
  processChatRemovedRetentionJob,
} from './chat-removed-retention.js'

const PREFIX = `chatret${Date.now()}`
const NOW = new Date('2001-06-01T12:00:00Z')
const DAY_MS = 24 * 60 * 60 * 1000

let channelId: string

function days(n: number, from = NOW): Date {
  return new Date(from.getTime() + n * DAY_MS)
}

beforeAll(async () => {
  const user = await prisma.user.create({
    data: {
      email: `${PREFIX}@example.com`,
      username: PREFIX,
      displayName: 'Chat Retention',
      passwordHash: 'x',
    },
  })
  const channel = await prisma.channel.create({
    data: {
      userId: user.id,
      slug: PREFIX,
      liveSourceMount: `${PREFIX}-mount`,
      liveSourcePass: 'x',
      liveSourcePassHash: 'x',
      rtmpStreamKey: `${PREFIX}-key`,
      rtmpStreamKeyHash: 'x',
    },
  })
  channelId = channel.id
})

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
})

afterAll(async () => {
  await prisma.chatMessage.deleteMany({ where: { channelId } })
  await prisma.channel.deleteMany({ where: { slug: PREFIX } })
  await prisma.user.deleteMany({ where: { username: PREFIX } })
  await prisma.$disconnect()
})

describe('chatRemovedRetentionDays', () => {
  it('defaults to 30', () => {
    expect(chatRemovedRetentionDays({})).toBe(DEFAULT_CHAT_REMOVED_RETENTION_DAYS)
  })
})

describe('processChatRemovedRetentionJob', () => {
  it('deletes old removed messages and keeps live or recently removed', async () => {
    const keepLive = await prisma.chatMessage.create({
      data: {
        channelId,
        handle: PREFIX,
        text: 'live',
        createdAt: days(-100),
      },
    })
    const keepRecent = await prisma.chatMessage.create({
      data: {
        channelId,
        handle: PREFIX,
        text: 'recent-removed',
        removedAt: days(-5),
        createdAt: days(-10),
      },
    })
    const prune = await prisma.chatMessage.create({
      data: {
        channelId,
        handle: PREFIX,
        text: 'old-removed',
        removedAt: days(-40),
        createdAt: days(-50),
      },
    })

    const summary = await processChatRemovedRetentionJob(prisma, { now: NOW, retentionDays: 30 })
    expect(summary.deleted).toBeGreaterThanOrEqual(1)

    expect(await prisma.chatMessage.count({ where: { id: prune.id } })).toBe(0)
    expect(await prisma.chatMessage.count({ where: { id: keepLive.id } })).toBe(1)
    expect(await prisma.chatMessage.count({ where: { id: keepRecent.id } })).toBe(1)
  })
})
