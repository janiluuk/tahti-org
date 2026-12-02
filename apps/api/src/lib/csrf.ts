// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { createHmac, timingSafeEqual } from 'node:crypto'
import type { FastifyReply } from 'fastify'
import { config } from '../config.js'

export const CSRF_HEADER = 'X-CSRF-Token'

/**
 * The token is an HMAC of the session id rather than a random value: a
 * sibling `*.tahti.live` page can overwrite the readable cookie, but it
 * cannot mint the token for someone else's session.
 */
export function csrfTokenFor(sessionId: string): string {
  return createHmac('sha256', config.sessionSecret).update(`csrf:${sessionId}`).digest('base64url')
}

export function csrfTokenMatches(sessionId: string, provided: unknown): boolean {
  if (typeof provided !== 'string' || provided === '') return false
  const expected = Buffer.from(csrfTokenFor(sessionId))
  const actual = Buffer.from(provided)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

/** Readable cookie + response header carrying the session's token, so a
 * same-origin page reads the cookie and a credentialed cross-origin client
 * (desktop) reads the exposed header. No-op while CSRF protection is off. */
export function issueCsrfToken(reply: FastifyReply, sessionId: string): void {
  if (config.csrfProtection === 'off') return
  const token = csrfTokenFor(sessionId)
  reply.header(CSRF_HEADER, token)
  reply.setCookie(config.csrfCookieName, token, {
    httpOnly: false,
    secure: config.isProd,
    sameSite: 'lax',
    maxAge: config.sessionMaxAgeSec,
    path: '/',
    domain: config.sessionCookieDomain,
  })
}

export function clearCsrfCookie(reply: FastifyReply): void {
  if (config.csrfProtection === 'off') return
  reply.clearCookie(config.csrfCookieName, { path: '/', domain: config.sessionCookieDomain })
}
