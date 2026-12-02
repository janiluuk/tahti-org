// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import fp from 'fastify-plugin'
import type { FastifyPluginAsync } from 'fastify'
import { config } from '../config.js'
import { CSRF_HEADER, csrfTokenFor, csrfTokenMatches, issueCsrfToken } from '../lib/csrf.js'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * Double-submit CSRF check for requests authenticated by the session cookie
 * (`CSRF_PROTECTION`, see config). Bearer tokens and API tokens are not sent
 * by the browser on its own, so they are not checked. Runs after the auth
 * plugin's preHandler, which resolves the session.
 */
const csrfPlugin: FastifyPluginAsync = async (fastify) => {
  fastify.addHook('preHandler', async (request, reply) => {
    const mode = config.csrfProtection
    const sessionId = request.authSessionId
    if (mode === 'off' || !request.authViaCookie || !sessionId) return

    if (request.cookies[config.csrfCookieName] !== csrfTokenFor(sessionId)) {
      issueCsrfToken(reply, sessionId)
    } else {
      reply.header(CSRF_HEADER, csrfTokenFor(sessionId))
    }

    if (SAFE_METHODS.has(request.method)) return
    const provided = request.headers[CSRF_HEADER.toLowerCase()]
    if (csrfTokenMatches(sessionId, provided)) return

    request.log.warn(
      {
        csrf: provided ? 'mismatch' : 'missing',
        mode,
        method: request.method,
        route: request.routeOptions.url,
        origin: request.headers.origin ?? null,
      },
      'CSRF token check failed',
    )
    if (mode === 'enforce') {
      return reply.status(403).send({
        error: 'This request could not be verified. Reload the page and try again.',
        code: 'csrf_failed',
      })
    }
  })
}

export default fp(csrfPlugin, { name: 'csrf', dependencies: ['auth'] })
