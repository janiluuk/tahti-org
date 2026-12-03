// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { prisma } from '@tahti/db'
import {
  DEFAULT_NOTIFICATION_READ_RETENTION_DAYS,
  notificationReadRetentionDays,
  processNotificationReadRetentionJob,
} from './notification-read-retention.js'

const PREFIX = `notifret${Date.now()}`
const NOW = new Date('2001-06-01T12:00:00Z')
const DAY_MS = 24 * 60 * 60 * 1000

let userId: string

function days(n: number, from = NOW): Date {
  return new Date(from.getTime() + n * DAY_MS)
}

beforeAll(async () => {
  const user = await prisma.user.create({
    data: {
      email: `${PREFIX}@example.com`,
      username: PREFIX,
      displayName: 'Notif Retention',
      passwordHash: 'x',
    },
  })
  userId = user.id
})

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
})

afterAll(async () => {
  await prisma.notification.deleteMany({ where: { userId } })
  await prisma.user.deleteMany({ where: { username: PREFIX } })
  await prisma.$disconnect()
})

describe('notificationReadRetentionDays', () => {
  it('defaults to 180', () => {
    expect(notificationReadRetentionDays({})).toBe(DEFAULT_NOTIFICATION_READ_RETENTION_DAYS)
  })
})

describe('processNotificationReadRetentionJob', () => {
  it('deletes old read non-sticky rows and keeps sticky or unread', async () => {
    const keepUnread = await prisma.notification.create({
      data: {
        userId,
        type: 'NEW_POST',
        title: `${PREFIX}-unread`,
        createdAt: days(-200),
      },
    })
    const keepSticky = await prisma.notification.create({
      data: {
        userId,
        type: 'NEW_POST',
        title: `${PREFIX}-sticky`,
        sticky: true,
        readAt: days(-200),
        createdAt: days(-200),
      },
    })
    const keepRecent = await prisma.notification.create({
      data: {
        userId,
        type: 'NEW_POST',
        title: `${PREFIX}-recent`,
        readAt: days(-10),
        createdAt: days(-10),
      },
    })
    const prune = await prisma.notification.create({
      data: {
        userId,
        type: 'NEW_POST',
        title: `${PREFIX}-old`,
        readAt: days(-190),
        createdAt: days(-190),
      },
    })

    const summary = await processNotificationReadRetentionJob(prisma, {
      now: NOW,
      retentionDays: 180,
    })
    expect(summary.deleted).toBeGreaterThanOrEqual(1)

    expect(await prisma.notification.count({ where: { id: prune.id } })).toBe(0)
    expect(await prisma.notification.count({ where: { id: keepUnread.id } })).toBe(1)
    expect(await prisma.notification.count({ where: { id: keepSticky.id } })).toBe(1)
    expect(await prisma.notification.count({ where: { id: keepRecent.id } })).toBe(1)
  })
})
