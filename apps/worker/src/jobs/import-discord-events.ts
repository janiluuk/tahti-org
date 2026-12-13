// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { importClutterReason } from '../lib/event-import-filter.js'
import {
  IMPORT_USER_AGENT,
  tahtiHostId,
  upsertExternalEvents,
  type ExternalEvent,
  type ExternalEventFields,
} from '../lib/external-event-upsert.js'
import { plainExcerpt } from '../lib/music-feeds.js'

export const DISCORD_EVENTS_SOURCE = 'discord'
const DEFAULT_DISCORD_API_BASE = 'https://discord.com/api/v10'
const DISCORD_CDN_BASE = 'https://cdn.discordapp.com'
const MAX_CHANNEL_MESSAGES = 50
const SNOWFLAKE_RE = /^\d{15,22}$/

const FINNISH_CITIES = [
  'Helsinki',
  'Espoo',
  'Vantaa',
  'Tampere',
  'Turku',
  'Oulu',
  'Jyväskylä',
  'Lahti',
  'Kuopio',
  'Pori',
  'Kouvola',
  'Joensuu',
  'Lappeenranta',
  'Hämeenlinna',
  'Vaasa',
  'Seinäjoki',
  'Rovaniemi',
  'Mikkeli',
  'Kotka',
  'Salo',
  'Porvoo',
  'Kokkola',
  'Hyvinkää',
  'Lohja',
  'Järvenpää',
  'Rauma',
  'Kajaani',
  'Kerava',
  'Savonlinna',
  'Nokia',
  'Ylöjärvi',
  'Kangasala',
] as const

const TICKET_HOSTS = [
  'biletti.fi',
  'tiketti.fi',
  'lippu.fi',
  'ticketmaster.fi',
  'ticketmaster.com',
  'kide.app',
  'eventu.al',
  'eventbrite.com',
  'eventbrite.fi',
  'ra.co',
  'residentadvisor.net',
  'dice.fm',
  'shotgun.live',
  'ticted.com',
  'fienta.com',
]

export interface DiscordGuildSource {
  guildId: string
  label: string
  token: string
}

export interface DiscordChannelSource {
  channelId: string
  guildId: string | null
  label: string
  token: string
}

export interface DiscordSources {
  guilds: DiscordGuildSource[]
  channels: DiscordChannelSource[]
}

export interface DiscordScheduledEvent {
  id: string
  guild_id: string
  name?: string | null
  description?: string | null
  scheduled_start_time?: string | null
  scheduled_end_time?: string | null
  status?: number | null
  image?: string | null
  entity_metadata?: { location?: string | null } | null
}

export interface DiscordEmbedField {
  name?: string | null
  value?: string | null
}

export interface DiscordEmbed {
  title?: string | null
  description?: string | null
  url?: string | null
  timestamp?: string | null
  image?: { url?: string | null } | null
  thumbnail?: { url?: string | null } | null
  fields?: DiscordEmbedField[] | null
}

export interface DiscordAttachment {
  url?: string | null
  content_type?: string | null
}

export interface DiscordMessage {
  id: string
  channel_id?: string | null
  guild_id?: string | null
  content?: string | null
  timestamp?: string | null
  embeds?: DiscordEmbed[] | null
  attachments?: DiscordAttachment[] | null
}

export interface DiscordImportResult {
  configured: boolean
  imported: number
  updated: number
  cancelled: number
  skipped: number
  merged: number
  failedSources: string[]
}

function sourceTokens(raw: string | undefined): Map<string, string> {
  return new Map(
    (raw ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const idx = entry.indexOf('=')
        return idx > 0 ? ([entry.slice(0, idx).trim(), entry.slice(idx + 1).trim()] as const) : null
      })
      .filter((parts): parts is readonly [string, string] =>
        Boolean(parts && parts[0] && parts[1]),
      ),
  )
}

export function discordAuthHeader(token: string): string {
  const trimmed = token.trim()
  if (/^(?:Bot|Bearer)\s+\S+/i.test(trimmed)) return trimmed
  return `Bot ${trimmed}`
}

/**
 * Parses configured Discord guilds and channels from environment variables:
 * - `DISCORD_EVENT_GUILDS`: `guildId` or `guildId:Label` (comma separated)
 * - `DISCORD_EVENT_CHANNELS`: `channelId`, `channelId:Label`, or
 *   `guildId/channelId:Label` (comma separated)
 * - `DISCORD_SOURCE_TOKENS`: optional per-source credentials (`id=token`,
 *   matching guildId or channelId)
 * - `DISCORD_BOT_TOKEN`: default bot token for sources without a dedicated token
 */
export function discordEventSources(env: NodeJS.ProcessEnv = process.env): DiscordSources {
  const shared = env.DISCORD_BOT_TOKEN?.trim() ?? ''
  const tokens = sourceTokens(env.DISCORD_SOURCE_TOKENS)

  const guilds: DiscordGuildSource[] = (env.DISCORD_EVENT_GUILDS ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [rawId, ...rest] = entry.split(':')
      const guildId = rawId!.trim()
      const label = rest.join(':').trim() || guildId
      const token = tokens.get(guildId) ?? shared
      return { guildId, label, token }
    })
    .filter((source) => SNOWFLAKE_RE.test(source.guildId) && Boolean(source.token))

  const channels: DiscordChannelSource[] = (env.DISCORD_EVENT_CHANNELS ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [rawId, ...rest] = entry.split(':')
      const idPart = rawId!.trim()
      const slash = idPart.indexOf('/')
      const guildId = slash > 0 ? idPart.slice(0, slash).trim() : null
      const channelId = slash > 0 ? idPart.slice(slash + 1).trim() : idPart
      const label = rest.join(':').trim() || channelId
      const token = tokens.get(channelId) ?? (guildId ? tokens.get(guildId) : undefined) ?? shared
      return { channelId, guildId, label, token }
    })
    .filter(
      (source) =>
        SNOWFLAKE_RE.test(source.channelId) &&
        (source.guildId === null || SNOWFLAKE_RE.test(source.guildId)) &&
        Boolean(source.token),
    )

  return { guilds, channels }
}

export function discordScheduledEventUrl(guildId: string, eventId: string): string {
  return `https://discord.com/events/${encodeURIComponent(guildId)}/${encodeURIComponent(eventId)}`
}

export function discordMessageUrl(
  guildId: string | null | undefined,
  channelId: string,
  messageId: string,
): string {
  const guildSegment = guildId && SNOWFLAKE_RE.test(guildId) ? encodeURIComponent(guildId) : '@me'
  return `https://discord.com/channels/${guildSegment}/${encodeURIComponent(channelId)}/${encodeURIComponent(messageId)}`
}

export function discordScheduledEventImageUrl(
  eventId: string,
  imageHash: string | null | undefined,
): string | null {
  const hash = imageHash?.trim()
  if (!hash) return null
  const ext = hash.startsWith('a_') ? 'gif' : 'png'
  return `${DISCORD_CDN_BASE}/guild-events/${encodeURIComponent(eventId)}/${encodeURIComponent(hash)}.${ext}?size=1024`
}

function stripDiscordMarkdown(text: string): string {
  return text
    .replace(/<t:\d+(?::[tTdDfFR])?>/g, ' ')
    .replace(/<[@#][!&]?\d+>/g, '')
    .replace(/<a?:([A-Za-z0-9_]+):\d+>/g, '')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1 ($2)')
    .replace(/[*_`~|>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractUrls(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s<>)\]]+/gi) ?? []
  return matches.map((url) => url.replace(/[.,;!?]+$/, ''))
}

function pickTicketUrl(urls: string[]): string | null {
  for (const raw of urls) {
    try {
      const host = new URL(raw).hostname.toLowerCase().replace(/^www\./, '')
      if (TICKET_HOSTS.some((known) => host === known || host.endsWith(`.${known}`))) {
        return raw
      }
    } catch {
      continue
    }
  }
  return null
}

function extractPrice(text: string): { priceText: string | null; isFree: boolean | null } {
  const euroMatch = text.match(
    /(?:^|[\s(,:;-])(\d{1,3}(?:[.,]\d{1,2})?(?:\s*[-–/]\s*\d{1,3}(?:[.,]\d{1,2})?)?\s*(?:€|eur\b))/i,
  )
  if (euroMatch?.[1]) {
    const normalized = euroMatch[1]
      .replace(/\s+/g, ' ')
      .replace(/\s*eur$/i, ' €')
      .trim()
    return { priceText: normalized, isFree: false }
  }
  if (
    /(?<![\p{L}])(?:free entry|free admission|vapaa pääsy|ilmainen|0\s*€)(?![\p{L}])/iu.test(text)
  ) {
    return { priceText: null, isFree: true }
  }
  return { priceText: null, isFree: null }
}

function inferCity(text: string): string {
  for (const city of FINNISH_CITIES) {
    const pattern = new RegExp(`(?<![\\p{L}])${city}(?![\\p{L}])`, 'iu')
    if (pattern.test(text)) return city
  }
  return 'Suomi'
}

function keepShow(fields: ExternalEventFields): ExternalEventFields | null {
  return importClutterReason({
    title: fields.title,
    description: fields.description,
    place: fields.place,
  }) === null
    ? fields
    : null
}

/** Tahti listing fields for one Discord Guild Scheduled Event, or null when
 * required fields are missing or the clutter/15+ filter drops it. */
export function toDiscordScheduledEvent(
  event: DiscordScheduledEvent,
  source: Pick<DiscordGuildSource, 'guildId' | 'label'>,
): ExternalEventFields | null {
  const title = stripDiscordMarkdown(event.name ?? '').slice(0, 200)
  if (!title || !event.scheduled_start_time) return null
  const startAt = new Date(event.scheduled_start_time)
  if (Number.isNaN(startAt.getTime())) return null
  const endAt = event.scheduled_end_time ? new Date(event.scheduled_end_time) : null
  const rawLocation = event.entity_metadata?.location?.trim() ?? ''
  const place = (rawLocation || source.label).slice(0, 200)
  const rawDescription = event.description ?? ''
  const urls = extractUrls(`${rawLocation}\n${rawDescription}`)
  const summary = plainExcerpt(stripDiscordMarkdown(rawDescription), 600)
  const { priceText, isFree } = extractPrice(`${title}\n${rawDescription}`)
  const location = inferCity(`${place}\n${rawDescription}\n${source.label}`)

  return keepShow({
    title,
    description: [summary, `Discord: ${source.label}`].filter(Boolean).join('\n\n'),
    place,
    location,
    eventUrl: discordScheduledEventUrl(event.guild_id || source.guildId, event.id),
    ticketUrl: pickTicketUrl(urls),
    imageUrl: discordScheduledEventImageUrl(event.id, event.image),
    startAt,
    endAt: endAt && !Number.isNaN(endAt.getTime()) ? endAt : null,
    ...(priceText !== null ? { priceText } : {}),
    ...(isFree !== null ? { isFree } : {}),
  })
}

function parseDateFromText(text: string): Date | null {
  const discordTs = text.match(/<t:(\d{9,12})(?::[tTdDfFR])?>/)
  if (discordTs?.[1]) {
    const date = new Date(Number(discordTs[1]) * 1000)
    if (!Number.isNaN(date.getTime())) return date
  }

  const iso = text.match(/\b(20\d{2}-\d{2}-\d{2})(?:[T\s]+(\d{1,2})[:.](\d{2}))?/)
  if (iso?.[1]) {
    const hh = iso[2] ? iso[2].padStart(2, '0') : '20'
    const mm = iso[3] ?? '00'
    const date = new Date(`${iso[1]}T${hh}:${mm}:00+02:00`)
    if (!Number.isNaN(date.getTime())) return date
  }

  const fi = text.match(
    /\b(\d{1,2})\.(\d{1,2})\.(20\d{2})\b(?:[^\n\d]{0,16}(?:klo\s*)?(\d{1,2})[:.](\d{2}))?/i,
  )
  if (fi?.[1] && fi[2] && fi[3]) {
    const day = Number(fi[1])
    const month = Number(fi[2])
    const year = Number(fi[3])
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const hh = fi[4] ? fi[4].padStart(2, '0') : '20'
      const mm = fi[5] ?? '00'
      const date = new Date(
        `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${hh}:${mm}:00+02:00`,
      )
      if (!Number.isNaN(date.getTime())) return date
    }
  }

  return null
}

function extractPlaceFromMessage(
  embed: DiscordEmbed | undefined,
  rawText: string,
  fallbackLabel: string,
): string {
  for (const field of embed?.fields ?? []) {
    const name = field.name?.trim().toLowerCase() ?? ''
    if (/^(?:venue|place|location|paikka|klubi|club)$/.test(name) && field.value?.trim()) {
      return stripDiscordMarkdown(field.value).slice(0, 200)
    }
  }
  const labeled = rawText.match(
    /(?:^|\n)\s*(?:venue|place|location|paikka|klubi)\s*[:\-–]\s*([^\n]{2,120})/i,
  )
  if (labeled?.[1]) {
    return stripDiscordMarkdown(labeled[1]).slice(0, 200)
  }
  const atPlace = rawText.match(/\s@\s+([A-ZÅÄÖ][\p{L}0-9 .,'&-]{2,60})/u)
  if (atPlace?.[1]) {
    return stripDiscordMarkdown(atPlace[1]).slice(0, 200)
  }
  return fallbackLabel.slice(0, 200)
}

function pickMessageImage(message: DiscordMessage, embed: DiscordEmbed | undefined): string | null {
  for (const att of message.attachments ?? []) {
    const url = att.url?.trim()
    if (!url || !url.startsWith('https://')) continue
    if (att.content_type?.startsWith('image/') || /\.(?:png|jpe?g|webp|gif)(?:\?|$)/i.test(url)) {
      return url
    }
  }
  const embedImg = embed?.image?.url?.trim() || embed?.thumbnail?.url?.trim() || null
  return embedImg && embedImg.startsWith('https://') ? embedImg : null
}

/**
 * Extracts a Tahti event listing from a Discord channel message (and its first
 * embed, if any), or returns null when the message is ordinary chatter without
 * a parseable event date or is dropped by the clutter/15+ filter.
 */
export function toDiscordChannelMessageEvent(
  message: DiscordMessage,
  source: Pick<DiscordChannelSource, 'channelId' | 'guildId' | 'label'>,
): ExternalEventFields | null {
  const embed = message.embeds?.[0]
  const content = message.content?.trim() ?? ''
  const embedFieldsText = (embed?.fields ?? [])
    .map((field) => [field.name, field.value].filter(Boolean).join(': '))
    .filter(Boolean)
    .join('\n')
  const rawBody = [embed?.description?.trim(), embedFieldsText, content]
    .filter(Boolean)
    .join('\n\n')
  if (!rawBody && !embed?.title) return null

  const firstContentLine = content
    .split('\n')
    .map((line) => stripDiscordMarkdown(line))
    .find((line) => line.length >= 3)
  const title = (stripDiscordMarkdown(embed?.title ?? '') || firstContentLine || '').slice(0, 200)
  if (!title) return null

  const startAt =
    parseDateFromText(`${embed?.title ?? ''}\n${rawBody}`) ??
    (embed?.timestamp ? new Date(embed.timestamp) : null)
  if (!startAt || Number.isNaN(startAt.getTime())) return null

  const place = extractPlaceFromMessage(embed, `${title}\n${rawBody}`, source.label)
  const location = inferCity(`${place}\n${rawBody}\n${source.label}`)
  const urls = [...(embed?.url ? [embed.url] : []), ...extractUrls(rawBody)]
  const { priceText, isFree } = extractPrice(`${title}\n${rawBody}`)
  const summary = plainExcerpt(stripDiscordMarkdown(rawBody), 600)
  const guildId = message.guild_id ?? source.guildId
  const eventUrl =
    guildId && SNOWFLAKE_RE.test(guildId)
      ? discordMessageUrl(guildId, message.channel_id || source.channelId, message.id)
      : embed?.url?.startsWith('https://')
        ? embed.url
        : discordMessageUrl(null, message.channel_id || source.channelId, message.id)

  return keepShow({
    title,
    description: [summary, `Discord: ${source.label}`].filter(Boolean).join('\n\n'),
    place,
    location,
    eventUrl,
    ticketUrl: pickTicketUrl(urls),
    imageUrl: pickMessageImage(message, embed),
    startAt,
    endAt: null,
    ...(priceText !== null ? { priceText } : {}),
    ...(isFree !== null ? { isFree } : {}),
  })
}

export type DiscordFetchJson = (url: string, authHeader: string) => Promise<unknown>

async function defaultDiscordFetchJson(url: string, authHeader: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: {
      Authorization: authHeader,
      Accept: 'application/json',
      'User-Agent': IMPORT_USER_AGENT,
    },
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

/**
 * Periodically imports upcoming events from configured Discord servers (Guild
 * Scheduled Events) and announcement channels (messages/embeds), hosted by the
 * Tahti account and deduplicated across all external calendars. Off until
 * `DISCORD_EVENT_GUILDS` or `DISCORD_EVENT_CHANNELS` plus credentials are set.
 */
export async function processImportDiscordEventsJob(
  prisma: PrismaClient,
  now: Date = new Date(),
  fetchJson: DiscordFetchJson = defaultDiscordFetchJson,
  sources: DiscordSources = discordEventSources(),
  apiBase: string = process.env.DISCORD_API_BASE?.trim() || DEFAULT_DISCORD_API_BASE,
): Promise<DiscordImportResult> {
  const configured = sources.guilds.length > 0 || sources.channels.length > 0
  const result: DiscordImportResult = {
    configured,
    imported: 0,
    updated: 0,
    cancelled: 0,
    skipped: 0,
    merged: 0,
    failedSources: [],
  }
  if (!configured) return result

  const hostId = await tahtiHostId(prisma)
  if (!hostId) return result

  const base = apiBase.replace(/\/+$/, '')
  const externalEvents: ExternalEvent[] = []

  for (const guild of sources.guilds) {
    const url = `${base}/guilds/${encodeURIComponent(guild.guildId)}/scheduled-events?with_user_count=false`
    try {
      const rows = (await fetchJson(url, discordAuthHeader(guild.token))) as DiscordScheduledEvent[]
      for (const event of Array.isArray(rows) ? rows : []) {
        externalEvents.push({
          id: `guild:${guild.guildId}:${event.id}`,
          cancelled: event.status === 4,
          fields: toDiscordScheduledEvent(event, guild),
        })
      }
    } catch {
      result.failedSources.push(`guild:${guild.guildId}`)
    }
  }

  for (const channel of sources.channels) {
    const url = `${base}/channels/${encodeURIComponent(channel.channelId)}/messages?limit=${MAX_CHANNEL_MESSAGES}`
    try {
      const rows = (await fetchJson(url, discordAuthHeader(channel.token))) as DiscordMessage[]
      for (const message of Array.isArray(rows) ? rows : []) {
        const fields = toDiscordChannelMessageEvent(message, channel)
        if (!fields) continue
        externalEvents.push({
          id: `msg:${channel.channelId}:${message.id}`,
          fields,
        })
      }
    } catch {
      result.failedSources.push(`channel:${channel.channelId}`)
    }
  }

  const stored = await upsertExternalEvents(
    prisma,
    hostId,
    DISCORD_EVENTS_SOURCE,
    externalEvents,
    now,
  )
  Object.assign(result, stored)

  console.log(
    JSON.stringify({
      component: 'import-discord-events',
      msg: `imported ${result.imported}, updated ${result.updated}, cancelled ${result.cancelled}, skipped ${result.skipped}`,
      ...result,
    }),
  )
  return result
}
