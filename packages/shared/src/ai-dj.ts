// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

// AI DJ: pure helpers shared by the API (splice, review, settings) and the
// worker (facts, prompts, guards). Everything the DJ says must come from the
// facts passed in; the guards below reject anything else.

export const AI_DJ_SEGMENT_KINDS = [
  'TRACK_INTRO',
  'NEW_RELEASES',
  'EVENTS',
  'ARTIST_FACT',
  'STATION_ID',
  'REQUEST',
] as const
export type AiDjSegmentKind = (typeof AI_DJ_SEGMENT_KINDS)[number]

export const AI_DJ_LANGUAGES = ['en', 'fi'] as const
export type AiDjLanguage = (typeof AI_DJ_LANGUAGES)[number]

/** Every M3U title of an AI segment starts with this, so players can label it. */
export const AI_DJ_TITLE_PREFIX = 'AI DJ'

export function aiDjM3uTitle(kind: AiDjSegmentKind): string {
  const label: Record<AiDjSegmentKind, string> = {
    TRACK_INTRO: 'Track intro',
    NEW_RELEASES: 'New releases',
    EVENTS: 'Upcoming shows',
    ARTIST_FACT: 'About the artist',
    STATION_ID: 'Station ID',
    REQUEST: 'Request',
  }
  return `${AI_DJ_TITLE_PREFIX} · ${label[kind]}`
}

export function isAiDjTitle(title: string | null | undefined): boolean {
  return typeof title === 'string' && title.startsWith(`${AI_DJ_TITLE_PREFIX} · `)
}

/** Tracks between breaks for each chattiness level (0 quiet, 1 normal, 2 chatty). */
export function aiDjBreakEvery(chattiness: number): number {
  if (chattiness <= 0) return 8
  if (chattiness >= 2) return 2
  return 4
}

/** How long a segment of each kind stays usable after it was written. */
export function aiDjSegmentTtlMs(kind: AiDjSegmentKind): number {
  const day = 24 * 60 * 60 * 1000
  if (kind === 'EVENTS' || kind === 'NEW_RELEASES') return day
  if (kind === 'REQUEST') return 6 * 60 * 60 * 1000
  return 7 * day
}

/**
 * Imported titles often carry the artist, release and track number:
 * "Yani & Ho - Mute8 LP - 07 - Atmos" → "Atmos".
 */
export function cleanTrackTitle(
  title: string,
  opts: { artistName?: string | null; releaseTitle?: string | null } = {},
): string {
  let t = title.trim()
  const parts = t
    .split(/\s+[-–—]\s+/)
    .map((p) => p.trim())
    .filter(Boolean)
  const lastNumber = parts.map((p) => /^\d{1,3}\.?$/.test(p)).lastIndexOf(true)
  if (lastNumber >= 0 && lastNumber < parts.length - 1) {
    t = parts.slice(lastNumber + 1).join(' - ')
  } else if (parts.length > 1) {
    const drop = (p: string) => {
      const lower = p.toLowerCase()
      if (/^\d{1,3}\.?$/.test(p)) return true
      if (opts.artistName && lower === opts.artistName.trim().toLowerCase()) return true
      if (opts.releaseTitle && lower === opts.releaseTitle.trim().toLowerCase()) return true
      return false
    }
    const kept = parts.filter((p) => !drop(p))
    if (kept.length > 0 && kept.length < parts.length) t = kept.join(' - ')
  }
  t = t.replace(/^\d{1,3}[.)]?\s+/, '')
  return t || title.trim()
}

const GENERIC_BIO_PATTERNS = [
  /^independent (artist|musician|producer)( based)? in [a-zåäö ]+\.?$/i,
  /^(artist|musician|producer|dj)( from| based in)? [a-zåäö ]+\.?$/i,
  /^(no bio|bio coming soon|tba|tbd|coming soon)\.?$/i,
]

/** True when a bio gives the DJ nothing real to say. */
export function isGenericBio(bio: string | null | undefined): boolean {
  const text = (bio ?? '').trim()
  if (text.length < 40) return true
  return GENERIC_BIO_PATTERNS.some((re) => re.test(text))
}

/** "/u/yaniho" → "tahti dot live slash u slash yaniho". */
export function spokenTahtiLink(path: string): string {
  const clean = path.replace(/^https?:\/\/(www\.)?tahti\.live/i, '').replace(/^\/+|\/+$/g, '')
  if (!clean) return 'tahti dot live'
  return `tahti dot live slash ${clean.split('/').join(' slash ')}`
}

function normaliseLinkPath(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.,!?;:]+$/, '')
    .trim()
}

/** Paths the text points listeners to, written or spoken. */
export function linksInText(text: string): string[] {
  const found: string[] = []
  const written = /tahti\.live(\/[a-z0-9\-_/]*)?/gi
  for (const m of text.matchAll(written)) {
    found.push(
      normaliseLinkPath(
        (m[1] ?? '')
          .replace(/^\/+|\/+$/g, '')
          .split('/')
          .join(' slash '),
      ),
    )
  }
  const spoken = /tahti dot live((?:\s+slash\s+[a-z0-9\-_]+)*)/gi
  for (const m of text.matchAll(spoken)) {
    found.push(normaliseLinkPath((m[1] ?? '').replace(/^\s*slash\s+/i, '')))
  }
  return found
}

/**
 * Link guard: a segment may only name Tahti paths that were passed in the
 * facts. Returns the offending paths (empty = ok).
 */
export function disallowedLinks(text: string, allowedPaths: string[]): string[] {
  const allowed = new Set(
    ['', ...allowedPaths].map((p) =>
      normaliseLinkPath(
        p
          .replace(/^\/+|\/+$/g, '')
          .split('/')
          .join(' slash '),
      ),
    ),
  )
  return linksInText(text).filter((p) => !allowed.has(p))
}

/** Pulls the first JSON object out of a model reply (code fences, chatter). */
export function extractJsonObject(raw: string): Record<string, unknown> | null {
  const text = raw.replace(/<think>[\s\S]*?<\/think>/g, '').trim()
  const start = text.indexOf('{')
  if (start < 0) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) {
        try {
          const parsed = JSON.parse(text.slice(start, i + 1)) as unknown
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : null
        } catch {
          return null
        }
      }
    }
  }
  return null
}

export const DEFAULT_AI_DJ_TONE: Record<AiDjLanguage, string> = {
  en: 'Warm, brief and plain-spoken, like a community radio host. No hype words.',
  fi: 'Lämmin, lyhyt ja selkeä, kuin lähiradion juontaja. Ei mainospuhetta.',
}

export const DEFAULT_AI_DJ_TEMPLATES: Record<AiDjSegmentKind, Record<AiDjLanguage, string>> = {
  TRACK_INTRO: {
    en: 'Introduce the next track in one or two sentences: say the title and the artist, and where to find the artist on Tahti ({artistLink}). Facts: {facts}',
    fi: 'Esittele seuraava kappale yhdellä tai kahdella lauseella: kerro nimi ja artisti sekä mistä artistin löytää Tahdista ({artistLink}). Faktat: {facts}',
  },
  NEW_RELEASES: {
    en: "Tell listeners about this week's new releases on Tahti in two or three sentences, naming each release and its artist. Facts: {facts}",
    fi: 'Kerro kuulijoille tämän viikon uusista julkaisuista Tahdissa kahdella tai kolmella lauseella, nimeä julkaisu ja artisti. Faktat: {facts}',
  },
  EVENTS: {
    en: 'Mention the upcoming live shows in two or three sentences with their real dates and venues. Facts: {facts}',
    fi: 'Mainitse tulevat keikat kahdella tai kolmella lauseella oikeine päivineen ja paikkoineen. Faktat: {facts}',
  },
  ARTIST_FACT: {
    en: 'Share one short fact about the artist, taken only from their bio or track notes, and where to find them on Tahti ({artistLink}). Facts: {facts}',
    fi: 'Kerro yksi lyhyt asia artistista vain hänen esittelynsä tai kappaleen tietojen pohjalta, ja mistä hänet löytää Tahdista ({artistLink}). Faktat: {facts}',
  },
  STATION_ID: {
    en: 'Say the station name, that Tahti is listener-supported with no ads, and that listeners can become members at tahti dot live slash join. One or two sentences. Facts: {facts}',
    fi: 'Sano aseman nimi, että Tahti on kuulijoiden tukema eikä siinä ole mainoksia, ja että jäseneksi voi liittyä osoitteessa tahti dot live slash join. Yksi tai kaksi lausetta. Faktat: {facts}',
  },
  REQUEST: {
    en: 'Give a short shoutout to the listener who requested the next track and introduce it. Facts: {facts}',
    fi: 'Anna lyhyt tervehdys kuulijalle, joka toivoi seuraavan kappaleen, ja esittele se. Faktat: {facts}',
  },
}

export function fillAiDjTemplate(body: string, vars: Record<string, string>): string {
  return body.replace(/\{([a-zA-Z]+)\}/g, (whole, key: string) => vars[key] ?? whole)
}

export interface AiDjChatMessage {
  role: 'system' | 'user'
  content: string
}

/** Prompt for one segment. The model must answer {"text": "..."}. */
export function buildAiDjSegmentMessages(input: {
  language: AiDjLanguage
  template: string
  tone: string
  facts: Record<string, unknown>
  allowedLinks: string[]
  stationName: string
}): AiDjChatMessage[] {
  const spokenLinks = input.allowedLinks.map(spokenTahtiLink)
  const artistLink = spokenLinks[0] ?? 'tahti dot live'
  const language = input.language === 'fi' ? 'Finnish' : 'English'
  return [
    {
      role: 'system',
      content: [
        `You are the AI DJ of ${input.stationName}, a station on Tahti. Speak ${language}.`,
        `Tone: ${input.tone}`,
        'Use only the facts given. Never invent dates, venues, sales, awards, chart positions or quotes.',
        `Only mention these Tahti links, spoken exactly like this: ${spokenLinks.length ? spokenLinks.join('; ') : 'none'}.`,
        'Answer with JSON only: {"text": "<what you say>"}. /no_think',
      ].join('\n'),
    },
    {
      role: 'user',
      content: fillAiDjTemplate(input.template, {
        facts: JSON.stringify(input.facts),
        artistLink,
        station: input.stationName,
      }),
    },
  ]
}

/** Second pass: list every claim not backed by the facts. */
export function buildAiDjFactCheckMessages(
  text: string,
  facts: Record<string, unknown>,
): AiDjChatMessage[] {
  return [
    {
      role: 'system',
      content:
        'You check radio scripts. List every factual claim in the script that the facts do not support. Station name, greetings, and the invitation to listen or become a member are not claims. Answer with JSON only: {"unsupported": ["..."]}. /no_think',
    },
    { role: 'user', content: `Facts: ${JSON.stringify(facts)}\nScript: ${text}` },
  ]
}

export function parseAiDjText(raw: string): string | null {
  const obj = extractJsonObject(raw)
  const text = obj && typeof obj.text === 'string' ? obj.text.trim() : ''
  if (!text || text.length > 700) return null
  return text
}

export function parseAiDjFactCheck(raw: string): string[] | null {
  const obj = extractJsonObject(raw)
  if (!obj || !Array.isArray(obj.unsupported)) return null
  return obj.unsupported.filter((c): c is string => typeof c === 'string' && c.trim() !== '')
}

const NON_MUSIC_EVENT =
  /\b(leikkipuisto|playground|näyttely|exhibition|kurssi|course|workshop|työpaja|luento|lecture|satutunti|story ?time|jumppa|yoga|jooga|kirjasto|library|markkinat|market)/i
const MUSIC_EVENT =
  /\b(keikka|konsertti|concert|gig|live|klubi|club|dj|festivaali|festival|band|bändi|orkesteri|kuoro|choir|jazz|rock|metal|techno|house|rap|hip[- ]hop|pop\b|klassinen|ooppera|opera)/i

/** Cheap first filter before asking the model; null = unsure, ask. */
export function guessMusicEvent(title: string, description?: string | null): boolean | null {
  const text = `${title} ${description ?? ''}`
  if (NON_MUSIC_EVENT.test(text) && !MUSIC_EVENT.test(title)) return false
  if (MUSIC_EVENT.test(text)) return true
  return null
}

export interface AiDjSpliceSegment {
  id: string
  kind: AiDjSegmentKind
  playbackKey: string
  durationSec: number | null
  targetSoundId: string | null
}

/**
 * Puts AI DJ breaks into a finished playlist: at most one break every
 * `breakEvery` tracks, each before a track. A segment written for that track
 * (intro, artist fact, request shoutout) wins; otherwise the next general one
 * (station ID, new releases, shows). Each segment airs at most once per list.
 * Rows not in `trackIds` (human announcement clips) don't count as tracks.
 */
export function spliceAiDjSegments<
  R extends { id: string; title: string; playbackKey: string; durationSec: number | null },
>(
  rows: R[],
  trackIds: Set<string>,
  segments: AiDjSpliceSegment[],
  breakEvery: number,
): (
  | R
  | {
      id: string
      title: string
      playbackKey: string
      durationSec: number | null
    }
)[] {
  if (segments.length === 0 || rows.length === 0) return rows
  const targeted = new Map<string, AiDjSpliceSegment[]>()
  const general: AiDjSpliceSegment[] = []
  for (const s of segments) {
    if (s.targetSoundId) {
      const list = targeted.get(s.targetSoundId) ?? []
      list.push(s)
      targeted.set(s.targetSoundId, list)
    } else {
      general.push(s)
    }
  }
  const out: ReturnType<typeof spliceAiDjSegments<R>> = []
  let tracksSinceBreak = breakEvery
  let generalIdx = 0
  for (const row of rows) {
    if (trackIds.has(row.id)) {
      if (tracksSinceBreak >= breakEvery) {
        const forTrack = targeted.get(row.id)?.shift()
        const pick = forTrack ?? (generalIdx < general.length ? general[generalIdx++] : undefined)
        if (pick) {
          out.push({
            id: `ai-dj:${pick.id}`,
            title: aiDjM3uTitle(pick.kind),
            playbackKey: pick.playbackKey,
            durationSec: pick.durationSec,
          })
          tracksSinceBreak = 0
        }
      }
      tracksSinceBreak++
    }
    out.push(row)
  }
  return out
}
