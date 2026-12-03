// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import {
  usesAuthRateLimit,
  editorRateLimitTier,
  isReleaseMutationRoute,
  isBulkImportRoute,
} from './rate-limit-routes.js'

describe('usesAuthRateLimit', () => {
  it('treats register and login POST as auth routes', () => {
    expect(usesAuthRateLimit('/api/auth/register', 'POST')).toBe(true)
    expect(usesAuthRateLimit('/api/auth/login', 'POST')).toBe(true)
  })

  it('treats email verification and password setup as auth routes', () => {
    expect(usesAuthRateLimit('/api/auth/verify', 'GET')).toBe(true)
    expect(usesAuthRateLimit('/api/auth/setup-password', 'GET')).toBe(true)
    expect(usesAuthRateLimit('/api/auth/setup-password', 'POST')).toBe(true)
  })

  it('treats social sign-in start and callback as auth routes, not the provider list', () => {
    expect(usesAuthRateLimit('/api/auth/oauth/google/start?returnTo=%2F', 'GET')).toBe(true)
    expect(usesAuthRateLimit('/api/auth/oauth/facebook/callback?code=x&state=y', 'GET')).toBe(true)
    expect(usesAuthRateLimit('/api/auth/oauth/providers', 'GET')).toBe(false)
  })

  it('treats setting a first password like changing one', () => {
    expect(usesAuthRateLimit('/api/me/password', 'POST')).toBe(true)
    expect(usesAuthRateLimit('/api/me/password/set', 'POST')).toBe(true)
  })

  it('treats chat POST as auth routes', () => {
    expect(usesAuthRateLimit('/api/chat/tahti-radio/token', 'POST')).toBe(true)
    expect(usesAuthRateLimit('/api/chat/message', 'POST')).toBe(true)
    expect(usesAuthRateLimit('/api/chat/tahti-radio/viewer-token', 'POST')).toBe(true)
  })

  it('does not rate-limit chat GET discovery on the auth bucket', () => {
    expect(usesAuthRateLimit('/api/chat/tahti-radio/access', 'GET')).toBe(false)
    expect(usesAuthRateLimit('/api/chat/tahti-radio/announcements', 'GET')).toBe(false)
    expect(usesAuthRateLimit('/api/chat/tahti-radio/reactions-token', 'GET')).toBe(false)
  })

  it('ignores unrelated routes', () => {
    expect(usesAuthRateLimit('/api/v1/channels', 'GET')).toBe(false)
    expect(usesAuthRateLimit('/api/v1/venues', 'GET')).toBe(false)
    expect(usesAuthRateLimit('/api/me/releases', 'GET')).toBe(false)
  })
})

describe('editorRateLimitTier', () => {
  it('applies heavy tier to render', () => {
    expect(editorRateLimitTier('/api/me/sound/x/editor/render', 'POST')).toBe('heavy')
  })

  it('applies draft tier to PATCH draft only', () => {
    expect(editorRateLimitTier('/api/me/sound/x/editor/draft', 'PATCH')).toBe('draft')
    expect(editorRateLimitTier('/api/me/sound/x/editor/draft', 'GET')).toBeNull()
    expect(editorRateLimitTier('/api/me/sound/x/editor/source', 'GET')).toBeNull()
  })
})

describe('isReleaseMutationRoute', () => {
  it('isolates release writes from the general API bucket', () => {
    expect(isReleaseMutationRoute('/api/me/releases', 'POST')).toBe(true)
    expect(isReleaseMutationRoute('/api/me/releases/abc/visual', 'PATCH')).toBe(true)
    expect(isReleaseMutationRoute('/api/me/releases/abc', 'DELETE')).toBe(true)
    expect(isReleaseMutationRoute('/api/me/releases', 'GET')).toBe(false)
    expect(isBulkImportRoute('/api/me/releases/import', 'POST')).toBe(true)
    expect(isReleaseMutationRoute('/api/me/releases/import', 'POST')).toBe(false)
  })
})
