// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { createHash } from 'node:crypto'

const SNOWFLAKE_RE = /^\d{15,22}$/

export const DISCORD_EVENTS_SOURCE = 'discord'

/** Calendar feeds to import, from `EVENTS_ICS_FEEDS`: https URLs separated by
 * commas, spaces or new lines. */
export function icsFeedUrls(value = process.env.EVENTS_ICS_FEEDS ?? ''): string[] {
  const urls: string[] = []
  for (const entry of value.split(/[\s,]+/)) {
    const url = entry.trim().replace(/^webcal:\/\//i, 'https://')
    if (!url) continue
    try {
      if (new URL(url).protocol === 'https:' && !urls.includes(url)) urls.push(url)
    } catch {
      continue
    }
  }
  return urls
}

/** The `externalSource` tag of events imported from one calendar feed. */
export function icsSource(feedUrl: string): string {
  const host = new URL(feedUrl).hostname.replace(/^www\./, '')
  return `ics:${host}:${createHash('sha256').update(feedUrl).digest('hex').slice(0, 8)}`
}

export interface DiscordGuildSourceId {
  guildId: string
  label: string
}

export interface DiscordChannelSourceId {
  channelId: string
  guildId: string | null
  label: string
}

/**
 * Configured Discord event sources without credentials:
 * - `DISCORD_EVENT_GUILDS`: `guildId` or `guildId:Label` (comma separated)
 * - `DISCORD_EVENT_CHANNELS`: `channelId`, `channelId:Label`, or
 *   `guildId/channelId:Label` (comma separated)
 */
export function discordEventSourceIds(env: NodeJS.ProcessEnv = process.env): {
  guilds: DiscordGuildSourceId[]
  channels: DiscordChannelSourceId[]
} {
  const entries = (value: string | undefined) =>
    (value ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const [rawId, ...rest] = entry.split(':')
        return { id: rawId!.trim(), label: rest.join(':').trim() }
      })

  const guilds = entries(env.DISCORD_EVENT_GUILDS)
    .map(({ id, label }) => ({ guildId: id, label: label || id }))
    .filter((source) => SNOWFLAKE_RE.test(source.guildId))

  const channels = entries(env.DISCORD_EVENT_CHANNELS)
    .map(({ id, label }) => {
      const slash = id.indexOf('/')
      const guildId = slash > 0 ? id.slice(0, slash).trim() : null
      const channelId = slash > 0 ? id.slice(slash + 1).trim() : id
      return { channelId, guildId, label: label || channelId }
    })
    .filter(
      (source) =>
        SNOWFLAKE_RE.test(source.channelId) &&
        (source.guildId === null || SNOWFLAKE_RE.test(source.guildId)),
    )

  return { guilds, channels }
}
