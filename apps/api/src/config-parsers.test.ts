// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import { parseCsrfMode, parseOriginList, parseSessionCookieDomain } from './config.js'

describe('config parsers', () => {
  it('reads CSRF_PROTECTION, defaulting to off', () => {
    expect(parseCsrfMode(undefined)).toBe('off')
    expect(parseCsrfMode('')).toBe('off')
    expect(parseCsrfMode('yes')).toBe('off')
    expect(parseCsrfMode(' Report ')).toBe('report')
    expect(parseCsrfMode('enforce')).toBe('enforce')
  })

  it('keeps the shared .tahti.live session cookie unless set to host', () => {
    expect(parseSessionCookieDomain(undefined, true)).toBe('.tahti.live')
    expect(parseSessionCookieDomain(undefined, false)).toBeUndefined()
    expect(parseSessionCookieDomain('host', true)).toBeUndefined()
    expect(parseSessionCookieDomain('', true)).toBeUndefined()
    expect(parseSessionCookieDomain('.example.org', true)).toBe('.example.org')
  })

  it('reads CORS_CREDENTIALED_ORIGINS, null when unset', () => {
    expect(parseOriginList(undefined)).toBeNull()
    expect(parseOriginList(' , ')).toBeNull()
    expect(parseOriginList('https://tahti.live/, https://beta.tahti.live')).toEqual([
      'https://tahti.live',
      'https://beta.tahti.live',
    ])
  })
})
