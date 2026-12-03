// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import {
  legacySessionCookieDomainFor,
  parseCsrfMode,
  parseOriginList,
  parseSessionCookieDomain,
} from './config.js'

describe('config parsers', () => {
  it('reads CSRF_PROTECTION, defaulting to off', () => {
    expect(parseCsrfMode(undefined)).toBe('off')
    expect(parseCsrfMode('')).toBe('off')
    expect(parseCsrfMode('yes')).toBe('off')
    expect(parseCsrfMode(' Report ')).toBe('report')
    expect(parseCsrfMode('enforce')).toBe('enforce')
  })

  it('defaults the session cookie to host-only, shared domain only when set', () => {
    expect(parseSessionCookieDomain(undefined)).toBeUndefined()
    expect(parseSessionCookieDomain('host')).toBeUndefined()
    expect(parseSessionCookieDomain('')).toBeUndefined()
    expect(parseSessionCookieDomain('.tahti.live')).toBe('.tahti.live')
    expect(parseSessionCookieDomain('.example.org')).toBe('.example.org')
  })

  it('expires the legacy shared cookie only in production when host-only', () => {
    expect(legacySessionCookieDomainFor(undefined, true)).toBe('.tahti.live')
    expect(legacySessionCookieDomainFor(undefined, false)).toBeUndefined()
    expect(legacySessionCookieDomainFor('.tahti.live', true)).toBeUndefined()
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
