// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { XMLParser } from 'fast-xml-parser'

export interface MusicNewsSource {
  key: string
  name: string
  feedUrl: string
}

/** Finnish music scene news feeds. Only headline, a short
 * plain-text excerpt and a link back are stored, never the article. */
export const MUSIC_NEWS_SOURCES: readonly MusicNewsSource[] = [
  { key: 'konekellari', name: 'Konekellari', feedUrl: 'https://konekellari.fi/feed/' },
  { key: 'soundi', name: 'Soundi', feedUrl: 'https://www.soundi.fi/feed/' },
  { key: 'rumba', name: 'Rumba', feedUrl: 'https://www.rumba.fi/feed/' },
  { key: 'inferno', name: 'Inferno', feedUrl: 'https://www.inferno.fi/feed/' },
  { key: 'kaaoszine', name: 'Kaaoszine', feedUrl: 'https://kaaoszine.fi/feed/' },
  { key: 'mesta', name: 'Mesta.net', feedUrl: 'https://mesta.net/feed/' },
  { key: 'noise', name: 'Noise.fi', feedUrl: 'https://www.noise.fi/feed/' },
  { key: 'metalliluola', name: 'Metalliluola', feedUrl: 'https://metalliluola.fi/feed/' },
  { key: 'jazzrytmit', name: 'Jazzrytmit', feedUrl: 'https://www.jazzrytmit.fi/feed/' },
  { key: 'radiohelsinki', name: 'Radio Helsinki', feedUrl: 'https://www.radiohelsinki.fi/feed/' },
  { key: 'yle-yhtyeet', name: 'Yle', feedUrl: 'https://yle.fi/rss/t/18-212265/fi' },
  { key: 'djmag', name: 'DJ Mag', feedUrl: 'https://djmag.com/rss.xml' },
  { key: 'mixmag', name: 'Mixmag', feedUrl: 'https://mixmag.net/rss.xml' },
  { key: 'xlr8r', name: 'XLR8R', feedUrl: 'https://xlr8r.com/feed/' },
  { key: 'cdm', name: 'CDM', feedUrl: 'https://cdm.link/feed/' },
  { key: 'synthtopia', name: 'Synthtopia', feedUrl: 'https://www.synthtopia.com/feed/' },
  { key: 'attackmag', name: 'Attack Magazine', feedUrl: 'https://www.attackmagazine.com/feed/' },
  { key: 'soundonsound', name: 'Sound On Sound', feedUrl: 'https://www.soundonsound.com/rss.xml' },
]

export const EXCERPT_MAX_CHARS = 280
const FETCH_TIMEOUT_MS = 15_000
const MAX_FEED_BYTES = 2 * 1024 * 1024
export const FEED_USER_AGENT = 'TahtiFeedImporter/1.0 (+https://tahti.live)'

export interface FeedEntry {
  externalId: string
  title: string
  link: string
  excerpt: string
  imageUrl: string | null
  publishedAt: Date | null
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  hellip: '…',
  ndash: '–',
  mdash: '—',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, code: string) => {
    if (code.startsWith('#x') || code.startsWith('#X')) {
      return String.fromCodePoint(parseInt(code.slice(2), 16))
    }
    if (code.startsWith('#')) {
      return String.fromCodePoint(parseInt(code.slice(1), 10))
    }
    return ENTITIES[code.toLowerCase()] ?? whole
  })
}

/** Plain text from feed HTML, cut on a word boundary with an ellipsis. */
export function plainExcerpt(html: string, maxChars = EXCERPT_MAX_CHARS): string {
  const text = decodeEntities(
    html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim()
    // WordPress appends "The post … appeared first on …" to excerpts.
    .replace(/\s*The post .* appeared first on .*$/i, '')
    .replace(/\s*\[(…|\.\.\.)\]\s*$/, '')
  if (text.length <= maxChars) return text
  const cut = text.slice(0, maxChars - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > maxChars * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (value && typeof value === 'object' && '#text' in value) {
    return String((value as { '#text': unknown })['#text'])
  }
  return ''
}

function safeImageUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!/^https?:\/\//i.test(trimmed)) return null
  return trimmed.slice(0, 1000)
}

function firstUrlAttr(node: unknown, requireImageType = false): string | null {
  const list = Array.isArray(node) ? node : node ? [node] : []
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const url = safeImageUrl(rec['@_url'])
    if (!url) continue
    if (requireImageType) {
      const type = typeof rec['@_type'] === 'string' ? rec['@_type'].toLowerCase() : ''
      if (type && !type.startsWith('image/')) continue
    }
    return url
  }
  return null
}

function firstImgInHtml(html: string): string | null {
  const match = /<img\b[^>]*\b(?:data-lazy-src|data-src|src)=["']([^"']+)["']/i.exec(html)
  return match ? safeImageUrl(decodeEntities(match[1])) : null
}

function firstHrefAttr(node: unknown): string | null {
  const list = Array.isArray(node) ? node : node ? [node] : []
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    const url = safeImageUrl((entry as Record<string, unknown>)['@_href'])
    if (url) return url
  }
  return null
}

function extractItemImage(item: Record<string, unknown>): string | null {
  const group =
    item['media:group'] && typeof item['media:group'] === 'object'
      ? (item['media:group'] as Record<string, unknown>)
      : null
  return (
    firstUrlAttr(item['media:content'], true) ??
    firstUrlAttr(item['media:thumbnail']) ??
    (group ? firstUrlAttr(group['media:content'], true) : null) ??
    (group ? firstUrlAttr(group['media:thumbnail']) : null) ??
    firstHrefAttr(item['itunes:image']) ??
    firstUrlAttr(item.enclosure, true) ??
    firstImgInHtml(textOf(item['content:encoded'])) ??
    firstImgInHtml(textOf(item.description))
  )
}

/** RSS 2.0 items as entries; items without a title or link are skipped. */
export function parseRssEntries(xml: string): FeedEntry[] {
  const parser = new XMLParser({ ignoreAttributes: false, cdataPropName: false })
  const doc = parser.parse(xml) as {
    rss?: { channel?: { item?: unknown } }
  }
  const raw = doc.rss?.channel?.item
  const items = Array.isArray(raw) ? raw : raw ? [raw] : []
  const entries: FeedEntry[] = []
  for (const item of items as Record<string, unknown>[]) {
    const title = plainExcerpt(textOf(item.title), 300)
    const link = textOf(item.link).trim()
    if (!title || !/^https?:\/\//.test(link)) continue
    const guid = textOf(item.guid).trim() || link
    const date = textOf(item.pubDate)
    const parsed = date ? new Date(date) : null
    entries.push({
      externalId: guid.slice(0, 500),
      title,
      link,
      excerpt: plainExcerpt(textOf(item.description)),
      imageUrl: extractItemImage(item),
      publishedAt: parsed && !Number.isNaN(parsed.getTime()) ? parsed : null,
    })
  }
  return entries
}

/** GET an allowlisted URL with a timeout and a size cap; no redirects. */
export async function fetchText(url: string, accept: string): Promise<string> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    redirect: 'error',
    headers: { Accept: accept, 'User-Agent': FEED_USER_AGENT },
  })
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`)
  }
  const body = await response.text()
  if (body.length > MAX_FEED_BYTES) {
    throw new Error('response too large')
  }
  return body
}
