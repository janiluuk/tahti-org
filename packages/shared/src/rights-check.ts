// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { AcoustidFullMatch } from './acoustid.js'
import { DJ_SET_MIN_DURATION_SEC } from './dto/sound-metadata.js'

/** An AcoustID score at or above this is the same recording: the track is held. */
export const RIGHTS_BLOCKING_SCORE = 0.8
/** Below the blocking score but at or above this is worth a board look. */
export const RIGHTS_REVIEW_SCORE = 0.5

const SET_CONTENT_TYPES = new Set(['DJ_SET', 'LIVE', 'SHOW', 'PODCAST', 'EPISODE'])

/**
 * Whether an upload must pass the copyright check before release. Tracks,
 * remixes and clips are gated; sets, shows and episodes carry other people's
 * music by design and are only screened. A "set" shorter than a real set is
 * treated as a track, so the label can't be used to skip the check.
 */
export function isRightsGatedContent(
  contentType: string | null | undefined,
  durationSec: number | null | undefined,
): boolean {
  if (!contentType || !SET_CONTENT_TYPES.has(contentType)) return true
  return (durationSec ?? 0) < DJ_SET_MIN_DURATION_SEC
}

export type RightsSignals = {
  isrc?: string
  label?: string
  copyright?: string
  storeMarkers: string[]
}

const STORE_MARKERS: Array<[string, RegExp]> = [
  ['Beatport', /beatport/i],
  ['Traxsource', /traxsource/i],
  ['Juno Download', /juno\s*download|junodownload/i],
  ['Bandcamp', /bandcamp/i],
  ['iTunes', /itunes|apple music/i],
  ['Amazon Music', /amazon/i],
  ['7digital', /7digital/i],
  ['Qobuz', /qobuz/i],
  ['Record pool', /promo only|for promotional use|djcity|bpm supreme|zipdj|record pool/i],
]

const MARKER_TAGS = [
  'comment',
  'description',
  'encoded_by',
  'encoder',
  'url',
  'www',
  'purl',
  'copyright',
  'publisher',
  'itunsmpb',
  'itunnorm',
]

function tagValue(tags: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = tags[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return undefined
}

/** Clues in a file's own tags that it was bought or released elsewhere. */
export function rightsSignalsFromTags(raw: Record<string, unknown>): RightsSignals {
  const tags: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) tags[key.toLowerCase()] = value
  const isrcRaw = tagValue(tags, 'isrc', 'tsrc')?.replace(/[-\s]/g, '').toUpperCase()
  const isrc = isrcRaw && /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrcRaw) ? isrcRaw : undefined
  const label = tagValue(tags, 'label', 'publisher', 'organization', 'tpub')
  const copyright = tagValue(tags, 'copyright', 'tcop')
  const haystack = MARKER_TAGS.map((key) => {
    if (key === 'itunsmpb' || key === 'itunnorm') return tags[key] ? 'itunes' : ''
    const value = tags[key]
    return typeof value === 'string' ? value : ''
  }).join('\n')
  const storeMarkers = STORE_MARKERS.filter(([, re]) => re.test(haystack)).map(([name]) => name)
  return {
    ...(isrc ? { isrc } : {}),
    ...(label ? { label: label.slice(0, 200) } : {}),
    ...(copyright ? { copyright: copyright.slice(0, 200) } : {}),
    storeMarkers,
  }
}

export function hasRightsSignals(signals: RightsSignals): boolean {
  return Boolean(signals.isrc || signals.label || signals.storeMarkers.length > 0)
}

export type RightsOutcome = 'CLEAN' | 'MATCH' | 'SIGNALS' | 'UNCHECKED' | 'ERROR'

/**
 * The screening result. Only a confident match to a recording AcoustID can
 * name blocks release; a weak match, a fingerprint known without a recording,
 * or store tags go to board review but release.
 */
export function rightsDecision(input: {
  checked: boolean
  fingerprinted: boolean
  match: AcoustidFullMatch | null
  signals: RightsSignals
}): { outcome: RightsOutcome; blocking: boolean } {
  if (!input.fingerprinted) return { outcome: 'ERROR', blocking: false }
  if (!input.checked) {
    return { outcome: hasRightsSignals(input.signals) ? 'SIGNALS' : 'UNCHECKED', blocking: false }
  }
  const match = input.match
  if (match && match.score >= RIGHTS_BLOCKING_SCORE && (match.title || match.recordingId)) {
    return { outcome: 'MATCH', blocking: true }
  }
  if ((match && match.score >= RIGHTS_REVIEW_SCORE) || hasRightsSignals(input.signals)) {
    return { outcome: 'SIGNALS', blocking: false }
  }
  return { outcome: 'CLEAN', blocking: false }
}

/** What the artist is told when a track is held. */
export function rightsHeldCopy(
  locale: 'en' | 'fi',
  input: { title: string; matchArtist?: string; matchTitle?: string },
): { title: string; body: string } {
  const known = [input.matchArtist, input.matchTitle].filter(Boolean).join(' – ')
  if (locale === 'fi') {
    return {
      title: `Kappaletta "${input.title}" ei julkaistu`,
      body: known
        ? `Se vastaa jo julkaistua äänitettä (${known}). Jos se on sinun, pyydä hallitusta tarkistamaan se kohdasta Ohje → Tuki.`
        : 'Se vastaa jo julkaistua äänitettä. Jos se on sinun, pyydä hallitusta tarkistamaan se kohdasta Ohje → Tuki.',
    }
  }
  return {
    title: `"${input.title}" was not released`,
    body: known
      ? `It matches a recording that is already out (${known}). If it is yours, ask the board to review it through Help → Support.`
      : 'It matches a recording that is already out. If it is yours, ask the board to review it through Help → Support.',
  }
}

/** Versions uploaded before the copyright gate shipped have no check and stay activatable. */
export const RIGHTS_GATE_SINCE = new Date('2026-12-15T00:00:00.000Z')

/** What the upload tray shows for a held track (status reads as not released). */
export const RIGHTS_HELD_PROCESSING_MESSAGE =
  'Not released: it matches a recording that is already out. If it is yours, ask the board to review it.'
