// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it, vi } from 'vitest'
import {
  DISCORD_EVENTS_SOURCE,
  discordAuthHeader,
  discordEventSources,
  processImportDiscordEventsJob,
  toDiscordChannelMessageEvent,
  toDiscordScheduledEvent,
  type DiscordMessage,
  type DiscordScheduledEvent,
} from './import-discord-events.js'

const NOW = new Date('2026-12-13T12:00:00Z')
const GUILD = { guildId: '123456789012345678', label: 'Helsinki Rave', token: 'bot-tok' }
const CHANNEL = {
  channelId: '223456789012345678',
  guildId: '123456789012345678',
  label: 'Tapahtumat',
  token: 'bot-tok',
}

const scheduledEvent = (patch: Partial<DiscordScheduledEvent> = {}): DiscordScheduledEvent => ({
  id: '333456789012345678',
  guild_id: GUILD.guildId,
  name: 'Subterranean Techno Night',
  description: 'Lineup TBA. Tickets https://biletti.fi/e/subterranean-techno 15 €',
  scheduled_start_time: '2026-12-19T22:00:00+02:00',
  scheduled_end_time: '2026-12-20T04:00:00+02:00',
  status: 1,
  image: 'abc123cover',
  entity_metadata: { location: 'Ääniwalli, Helsinki' },
  ...patch,
})

function fakePrisma(
  known: Array<{ id: string; externalId: string; status: string }> = [],
  upcoming: Array<{
    id: string
    title: string
    place: string
    startAt: Date
    ticketUrl: string | null
    externalSource: string | null
  }> = [],
) {
  return {
    user: { findUnique: vi.fn().mockResolvedValue({ id: 'host' }) },
    artistEvent: {
      findMany: vi
        .fn()
        .mockImplementation(({ where }: { where: { externalSource?: string } }) =>
          Promise.resolve(where.externalSource ? known : upcoming),
        ),
      create: vi.fn().mockResolvedValue({ id: 'created-1' }),
      update: vi.fn().mockResolvedValue({}),
    },
  }
}

describe('Discord events import', () => {
  it('parses configured guilds, channels, and per-source credentials', () => {
    expect(discordEventSources({ DISCORD_EVENT_GUILDS: '123456789012345678:Guild' })).toEqual({
      guilds: [],
      channels: [],
    })

    const parsed = discordEventSources({
      DISCORD_BOT_TOKEN: 'shared-bot',
      DISCORD_EVENT_GUILDS: '123456789012345678:Helsinki Rave, bad-id',
      DISCORD_EVENT_CHANNELS:
        '123456789012345678/223456789012345678:Gigs, 323456789012345678:Club Feed',
      DISCORD_SOURCE_TOKENS: '323456789012345678=Bearer custom-token',
    })
    expect(parsed.guilds).toEqual([
      { guildId: '123456789012345678', label: 'Helsinki Rave', token: 'shared-bot' },
    ])
    expect(parsed.channels).toEqual([
      {
        channelId: '223456789012345678',
        guildId: '123456789012345678',
        label: 'Gigs',
        token: 'shared-bot',
      },
      {
        channelId: '323456789012345678',
        guildId: null,
        label: 'Club Feed',
        token: 'Bearer custom-token',
      },
    ])
    expect(discordAuthHeader('raw-bot-token')).toBe('Bot raw-bot-token')
    expect(discordAuthHeader('Bearer custom-token')).toBe('Bearer custom-token')
  })

  it('maps Discord guild scheduled events and filters out family clutter', () => {
    const fields = toDiscordScheduledEvent(scheduledEvent(), GUILD)!
    expect(fields).toMatchObject({
      title: 'Subterranean Techno Night',
      place: 'Ääniwalli, Helsinki',
      location: 'Helsinki',
      eventUrl: `https://discord.com/events/${GUILD.guildId}/333456789012345678`,
      ticketUrl: 'https://biletti.fi/e/subterranean-techno',
      imageUrl:
        'https://cdn.discordapp.com/guild-events/333456789012345678/abc123cover.png?size=1024',
      priceText: '15 €',
      isFree: false,
    })
    expect(fields.description).toContain('Discord: Helsinki Rave')

    expect(toDiscordScheduledEvent(scheduledEvent({ name: 'Vauvamuskari aamu' }), GUILD)).toBeNull()
  })

  it('parses channel messages with Discord timestamps, embeds, attachments and Finnish dates', () => {
    const tsSeconds = Math.floor(new Date('2026-12-20T21:00:00Z').getTime() / 1000)
    const embedMessage: DiscordMessage = {
      id: '443456789012345678',
      channel_id: CHANNEL.channelId,
      guild_id: CHANNEL.guildId,
      embeds: [
        {
          title: 'Deep Bass Tampere',
          description: `Starts <t:${tsSeconds}:F>\nFree entry all night!\nTickets https://tiketti.fi/deep-bass`,
          fields: [{ name: 'Venue', value: 'Klubi Tampere' }],
          image: { url: 'https://cdn.discordapp.com/attachments/1/2/flyer.jpg' },
        },
      ],
    }
    const parsedEmbed = toDiscordChannelMessageEvent(embedMessage, CHANNEL)!
    expect(parsedEmbed).toMatchObject({
      title: 'Deep Bass Tampere',
      place: 'Klubi Tampere',
      location: 'Tampere',
      eventUrl: `https://discord.com/channels/${CHANNEL.guildId}/${CHANNEL.channelId}/443456789012345678`,
      ticketUrl: 'https://tiketti.fi/deep-bass',
      imageUrl: 'https://cdn.discordapp.com/attachments/1/2/flyer.jpg',
      isFree: true,
    })
    expect(parsedEmbed.startAt.toISOString()).toBe('2026-12-20T21:00:00.000Z')

    const plainMessage: DiscordMessage = {
      id: '553456789012345678',
      content: '**Acid Warehouse**\n26.12.2026 klo 23:00\nPaikka: Kaiku, Helsinki\nLiput 12/15€',
      attachments: [
        {
          url: 'https://cdn.discordapp.com/attachments/1/3/poster.webp',
          content_type: 'image/webp',
        },
      ],
    }
    const parsedPlain = toDiscordChannelMessageEvent(plainMessage, CHANNEL)!
    expect(parsedPlain).toMatchObject({
      title: 'Acid Warehouse',
      place: 'Kaiku, Helsinki',
      location: 'Helsinki',
      imageUrl: 'https://cdn.discordapp.com/attachments/1/3/poster.webp',
      priceText: '12/15€',
      isFree: false,
    })

    const chatter: DiscordMessage = {
      id: '663456789012345678',
      content: 'Anyone going out this weekend?',
    }
    expect(toDiscordChannelMessageEvent(chatter, CHANNEL)).toBeNull()
  })

  it('imports guild events and channel posts, refreshes known rows, cancels removed ones, and deduplicates', async () => {
    const prisma = fakePrisma(
      [
        { id: 'row-known', externalId: `guild:${GUILD.guildId}:known`, status: 'PUBLISHED' },
        { id: 'row-gone', externalId: `guild:${GUILD.guildId}:gone`, status: 'PUBLISHED' },
      ],
      [
        {
          id: 'existing-other',
          title: 'Subterranean Techno Night',
          place: 'Ääniwalli, Helsinki',
          startAt: new Date('2026-12-19T20:00:00Z'),
          ticketUrl: null,
          externalSource: 'konekellari',
        },
      ],
    )
    const fetchJson = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/scheduled-events')) {
        return Promise.resolve([
          scheduledEvent(),
          scheduledEvent({
            id: 'fresh',
            name: 'Modular Live Set',
            scheduled_start_time: '2026-12-21T20:00:00+02:00',
          }),
          scheduledEvent({ id: 'known', name: 'Updated Show Name' }),
          scheduledEvent({ id: 'gone', status: 4 }),
        ])
      }
      return Promise.resolve([
        {
          id: 'msg-fresh',
          content: 'Jungle Sunday\n2026-12-27 21:00\nVenue: Post Bar, Helsinki',
        },
      ])
    })

    const result = await processImportDiscordEventsJob(prisma as never, NOW, fetchJson, {
      guilds: [GUILD],
      channels: [CHANNEL],
    })
    expect(result).toMatchObject({
      configured: true,
      imported: 2,
      updated: 1,
      cancelled: 1,
      skipped: 1,
      failedSources: [],
    })
    expect(fetchJson).toHaveBeenCalledWith(
      expect.stringContaining(`/guilds/${GUILD.guildId}/scheduled-events`),
      'Bot bot-tok',
    )
    expect(fetchJson).toHaveBeenCalledWith(
      expect.stringContaining(`/channels/${CHANNEL.channelId}/messages?limit=50`),
      'Bot bot-tok',
    )
    expect(prisma.artistEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        title: 'Modular Live Set',
        externalSource: DISCORD_EVENTS_SOURCE,
        externalId: `guild:${GUILD.guildId}:fresh`,
        status: 'PUBLISHED',
      }),
    })
    expect(prisma.artistEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        title: 'Jungle Sunday',
        externalSource: DISCORD_EVENTS_SOURCE,
        externalId: `msg:${CHANNEL.channelId}:msg-fresh`,
        status: 'PUBLISHED',
      }),
    })
    expect(prisma.artistEvent.update).toHaveBeenCalledWith({
      where: { id: 'row-gone' },
      data: { status: 'CANCELLED' },
    })
  })

  it('does nothing when unconfigured and records sources that fail', async () => {
    const prisma = fakePrisma()
    const empty = await processImportDiscordEventsJob(prisma as never, NOW, vi.fn(), {
      guilds: [],
      channels: [],
    })
    expect(empty.configured).toBe(false)

    const failed = await processImportDiscordEventsJob(
      prisma as never,
      NOW,
      vi.fn().mockRejectedValue(new Error('HTTP 403')),
      { guilds: [GUILD], channels: [CHANNEL] },
    )
    expect(failed.failedSources).toEqual([`guild:${GUILD.guildId}`, `channel:${CHANNEL.channelId}`])
  })
})
