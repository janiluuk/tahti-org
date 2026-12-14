// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '@tahti/db'
import { icsSource } from '@tahti/shared'
import { buildApp } from '../../server.js'
import { listEventSources } from './event-sources.js'
import {
  cleanupUsersByEmailPrefix,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const PREFIX = 'event-sources-admin-'
const DAY = 24 * 60 * 60 * 1000
const GUILD = '111111111111111111'
const CHANNEL = '222222222222222222'
const FEED = 'https://www.venue.example/calendar.ics?token=secret'
const OLD_FEED = 'https://old.example/feed.ics'
const DIRECTORY = `${PREFIX}directory`

describe('admin event sources', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let boardCookie: string
  let artistCookie: string
  const now = new Date()

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const host = await createTestArtist(prisma, {
      email: `${PREFIX}host@example.com`,
      username: `${PREFIX}host`,
    })
    artistCookie = await sessionCookieFor(prisma, host.id)
    const board = await createTestArtist(prisma, {
      email: `${PREFIX}board@example.com`,
      username: `${PREFIX}board`,
      isMember: true,
      isBoard: true,
    })
    boardCookie = await sessionCookieFor(prisma, board.id)
    let n = 0
    const event = (externalSource: string, startInDays: number, eventUrl?: string) =>
      prisma.artistEvent.create({
        data: {
          userId: host.id,
          title: `${PREFIX}${++n}`,
          place: 'Tavastia',
          location: 'Helsinki',
          startAt: new Date(now.getTime() + startInDays * DAY),
          externalSource,
          externalId: `${PREFIX}${n}`,
          eventUrl: eventUrl ?? null,
        },
      })
    await event(DIRECTORY, 3)
    await event(DIRECTORY, -3)
    await event('discord', 2, `https://discord.com/events/${GUILD}/333333333333333333`)
    await event('discord', 4, `https://discord.com/channels/${GUILD}/${CHANNEL}/444444444444444444`)
    await event(icsSource(FEED), 5)
    await event(icsSource(OLD_FEED), -10)
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('counts each source and keeps calendar feed tokens out', async () => {
    const sources = await listEventSources(
      prisma,
      {
        DISCORD_EVENT_GUILDS: `${GUILD}:Club server`,
        DISCORD_EVENT_CHANNELS: `${GUILD}/${CHANNEL}:gigs`,
        EVENTS_ICS_FEEDS: FEED,
      },
      now,
    )
    const by = (id: string) => sources.find((source) => source.id === id)
    expect(by(DIRECTORY)).toMatchObject({ kind: 'directory', total: 2, upcoming: 1 })
    expect(by(DIRECTORY)!.lastImportedAt).not.toBeNull()
    expect(by(GUILD)).toMatchObject({ kind: 'discord-server', label: 'Club server', total: 1 })
    expect(by(CHANNEL)).toMatchObject({ kind: 'discord-channel', label: 'gigs', total: 1 })
    expect(by(icsSource(FEED))).toMatchObject({
      kind: 'calendar',
      label: 'venue.example',
      configured: true,
      total: 1,
      upcoming: 1,
    })
    expect(by(icsSource(OLD_FEED))).toMatchObject({
      kind: 'calendar',
      label: 'old.example',
      configured: false,
      upcoming: 0,
    })
    expect(JSON.stringify(sources)).not.toContain('secret')
    expect(sources.some((source) => source.id === 'discord')).toBe(false)
  })

  it('is for the board only', async () => {
    const denied = await app.inject({
      method: 'GET',
      url: '/api/admin/events/sources',
      headers: { cookie: artistCookie },
    })
    expect(denied.statusCode).toBe(403)
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/events/sources',
      headers: { cookie: boardCookie },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().sources.some((source: { id: string }) => source.id === DIRECTORY)).toBe(true)
  })
})
