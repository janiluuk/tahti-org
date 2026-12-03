// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyReply } from 'fastify'
import { config } from '../config.js'

/** Expire session, CSRF and refresh cookies that an older deploy scoped to the
 * shared `.tahti.live` domain, so they cannot shadow the host-only ones. */
export function clearLegacyDomainCookies(reply: FastifyReply): void {
  const domain = config.legacySessionCookieDomain
  if (!domain) return
  reply.clearCookie(config.sessionCookieName, { path: '/', domain })
  reply.clearCookie(config.csrfCookieName, { path: '/', domain })
  reply.clearCookie(config.refreshCookieName, { path: config.refreshCookiePath, domain })
}
