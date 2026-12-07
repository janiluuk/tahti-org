// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { prisma } from '@tahti/db'
import {
  eventRetentionApply,
  eventRetentionDays,
  processEventRetentionJob,
} from './event-retention.js'

const PREFIX = `evret${Date.now()}`
const NOW = new Date('2001-06-01T12:00:00Z')
const DAY_MS = 24 * 60 * 60 * 1000

let userId: string
let channelId: string
let releaseId: string

function days(n: number): Date {
  return new Date(NOW.getTime() + n * DAY_MS)
}

async function seed() {
  await prisma.radioPlayLog.deleteMany({ where: { channelId } })
  await prisma.smartLinkClick.deleteMany({ where: { releaseId } })
  await prisma.radioPlayLog.createMany({
    data: [
      { channelId, title: 'old', artistName: 'A', playedAt: days(-200) },
      { channelId, title: 'new', artistName: 'A', playedAt: days(-10) },
    ],
  })
  await prisma.smartLinkClick.createMany({
    data: [
      { releaseId, platform: 'spotify', createdAt: days(-181) },
      { releaseId, platform: 'spotify', createdAt: days(-200) },
      { releaseId, platform: 'tidal', createdAt: days(-1) },
    ],
  })
}

beforeAll(async () => {
  const user = await prisma.user.create({
    data: {
      email: `${PREFIX}@example.com`,
      username: PREFIX,
      displayName: 'Event Retention',
      passwordHash: 'x',
    },
  })
  userId = user.id
  const channel = await prisma.channel.create({
    data: {
      userId,
      slug: PREFIX,
      liveSourceMount: `${PREFIX}-mount`,
      liveSourcePass: 'x',
      liveSourcePassHash: 'x',
      rtmpStreamKey: `${PREFIX}-key`,
      rtmpStreamKeyHash: 'x',
    },
  })
  channelId = channel.id
  const release = await prisma.release.create({
    data: {
      userId,
      title: 'Retention',
      type: 'SINGLE',
      releaseDate: new Date('2000-01-01'),
      smartLinkSlug: PREFIX,
    },
  })
  releaseId = release.id
})

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
})

afterAll(async () => {
  await prisma.radioPlayLog.deleteMany({ where: { channelId } })
  await prisma.smartLinkClick.deleteMany({ where: { releaseId } })
  await prisma.release.deleteMany({ where: { id: releaseId } })
  await prisma.channel.deleteMany({ where: { id: channelId } })
  await prisma.user.deleteMany({ where: { id: userId } })
  await prisma.$disconnect()
})

describe('event retention settings', () => {
  it('defaults to 180 days and reads positive whole days from env', () => {
    expect(eventRetentionDays('smart-link-click', {})).toBe(180)
    expect(eventRetentionDays('radio-play-log', { RADIO_PLAY_LOG_RETENTION_DAYS: '30' })).toBe(30)
    expect(eventRetentionDays('radio-play-log', { RADIO_PLAY_LOG_RETENTION_DAYS: '-1' })).toBe(180)
    expect(eventRetentionDays('smart-link-click', { SMART_LINK_CLICK_RETENTION_DAYS: '1.5' })).toBe(
      180,
    )
  })

  it('only deletes when EVENT_RETENTION_APPLY is 1', () => {
    expect(eventRetentionApply({})).toBe(false)
    expect(eventRetentionApply({ EVENT_RETENTION_APPLY: 'true' })).toBe(false)
    expect(eventRetentionApply({ EVENT_RETENTION_APPLY: '1' })).toBe(true)
  })
})

describe('processEventRetentionJob', () => {
  it('counts expired rows without deleting on a dry run', async () => {
    await seed()
    const summary = await processEventRetentionJob(prisma, { now: NOW, env: {} })
    expect(summary.apply).toBe(false)
    const byKey = Object.fromEntries(summary.tables.map((t) => [t.key, t]))
    expect(byKey['smart-link-click']).toMatchObject({ deleted: 0, retentionDays: 180 })
    expect(byKey['smart-link-click']!.expired).toBeGreaterThanOrEqual(2)
    expect(byKey['radio-play-log']!.expired).toBeGreaterThanOrEqual(1)
    expect(await prisma.smartLinkClick.count({ where: { releaseId } })).toBe(3)
    expect(await prisma.radioPlayLog.count({ where: { channelId } })).toBe(2)
  })

  it('deletes only rows past the window when applied, in batches', async () => {
    await seed()
    const summary = await processEventRetentionJob(prisma, {
      now: NOW,
      env: { EVENT_RETENTION_APPLY: '1' },
      batchSize: 1,
    })
    expect(summary.apply).toBe(true)
    expect(await prisma.smartLinkClick.findMany({ where: { releaseId } })).toHaveLength(1)
    const left = await prisma.radioPlayLog.findMany({ where: { channelId } })
    expect(left.map((r) => r.title)).toEqual(['new'])
  })
})
