// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FastifyReply } from 'fastify'
import { config } from '../config.js'
import { clearLegacyDomainCookies } from './legacy-cookies.js'

const mutableConfig = config as { legacySessionCookieDomain: string | undefined }

function makeReply() {
  const clearCookie = vi.fn()
  return { reply: { clearCookie } as unknown as FastifyReply, clearCookie }
}

describe('clearLegacyDomainCookies', () => {
  const original = mutableConfig.legacySessionCookieDomain

  afterEach(() => {
    mutableConfig.legacySessionCookieDomain = original
  })

  it('does nothing without a legacy domain', () => {
    mutableConfig.legacySessionCookieDomain = undefined
    const { reply, clearCookie } = makeReply()
    clearLegacyDomainCookies(reply)
    expect(clearCookie).not.toHaveBeenCalled()
  })

  it('expires session, csrf and refresh cookies on the legacy domain', () => {
    mutableConfig.legacySessionCookieDomain = '.tahti.live'
    const { reply, clearCookie } = makeReply()
    clearLegacyDomainCookies(reply)
    expect(clearCookie).toHaveBeenCalledWith(config.sessionCookieName, {
      path: '/',
      domain: '.tahti.live',
    })
    expect(clearCookie).toHaveBeenCalledWith(config.csrfCookieName, {
      path: '/',
      domain: '.tahti.live',
    })
    expect(clearCookie).toHaveBeenCalledWith(config.refreshCookieName, {
      path: config.refreshCookiePath,
      domain: '.tahti.live',
    })
  })
})
