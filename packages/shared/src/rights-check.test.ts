// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import {
  isRightsGatedContent,
  rightsDecision,
  rightsHeldCopy,
  rightsSignalsFromTags,
} from './rights-check.js'

const noSignals = { storeMarkers: [] }

describe('isRightsGatedContent', () => {
  it('gates tracks and remixes', () => {
    expect(isRightsGatedContent('TRACK', 240)).toBe(true)
    expect(isRightsGatedContent('REMIX', 300)).toBe(true)
    expect(isRightsGatedContent(null, 300)).toBe(true)
  })

  it('lets real sets through but treats a short "set" as a track', () => {
    expect(isRightsGatedContent('DJ_SET', 3600)).toBe(false)
    expect(isRightsGatedContent('DJ_SET', 240)).toBe(true)
    expect(isRightsGatedContent('LIVE', 240)).toBe(true)
  })
})

describe('rightsSignalsFromTags', () => {
  it('reads ISRC, label and store markers', () => {
    expect(
      rightsSignalsFromTags({
        TSRC: 'gb-ab1-23-45678',
        publisher: 'Some Label',
        comment: 'Purchased at Beatport.com',
      }),
    ).toEqual({ isrc: 'GBAB12345678', label: 'Some Label', storeMarkers: ['Beatport'] })
  })

  it('finds nothing in a plain bounce', () => {
    expect(rightsSignalsFromTags({ title: 'Tidal', encoder: 'Lavf60' })).toEqual(noSignals)
  })
})

describe('rightsDecision', () => {
  const match = { acoustidId: 'a1', score: 0.95, title: 'Burning', artist: 'Someone' }

  it('holds a confident match to a named recording', () => {
    expect(
      rightsDecision({ checked: true, fingerprinted: true, match, signals: noSignals }),
    ).toEqual({ outcome: 'MATCH', blocking: true })
  })

  it('sends a weak or unnamed match to review without holding', () => {
    expect(
      rightsDecision({
        checked: true,
        fingerprinted: true,
        match: { ...match, score: 0.6 },
        signals: noSignals,
      }),
    ).toEqual({ outcome: 'SIGNALS', blocking: false })
    expect(
      rightsDecision({
        checked: true,
        fingerprinted: true,
        match: { acoustidId: 'a1', score: 0.99 },
        signals: noSignals,
      }),
    ).toEqual({ outcome: 'SIGNALS', blocking: false })
  })

  it('is clean with no match and no clues', () => {
    expect(
      rightsDecision({ checked: true, fingerprinted: true, match: null, signals: noSignals }),
    ).toEqual({ outcome: 'CLEAN', blocking: false })
  })

  it('cannot decide without a fingerprint or a lookup service', () => {
    expect(
      rightsDecision({ checked: true, fingerprinted: false, match: null, signals: noSignals }),
    ).toEqual({ outcome: 'ERROR', blocking: false })
    expect(
      rightsDecision({ checked: false, fingerprinted: true, match: null, signals: noSignals }),
    ).toEqual({ outcome: 'UNCHECKED', blocking: false })
  })
})

describe('rightsHeldCopy', () => {
  it('names the matched recording in the member language', () => {
    expect(
      rightsHeldCopy('fi', { title: 'Burning', matchArtist: 'X', matchTitle: 'Y' }).title,
    ).toBe('Kappaletta "Burning" ei julkaistu')
    expect(rightsHeldCopy('en', { title: 'Burning' }).body).toContain('Help → Support')
  })
})
