// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { config } from '../config.js'

const NATIVE_ORIGINS = ['tauri://localhost', 'http://tauri.localhost', 'https://tauri.localhost']

/** Web origins the API trusts: CORS with credentials, and OAuth sign-in redirect targets. */
export function isAllowedOrigin(origin: string): boolean {
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    return false
  }

  if (origin === config.appUrl) return true

  if (NATIVE_ORIGINS.includes(origin)) {
    return true
  }

  if (
    url.protocol === 'https:' &&
    (url.hostname === 'tahti.live' || url.hostname.endsWith('.tahti.live'))
  ) {
    return true
  }

  // Local/dev/e2e stacks publish web and api on different localhost ports —
  // those are cross-origin too, so allow them outside production.
  if (!config.isProd && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')) {
    return true
  }

  return false
}

/** Whether an allowed origin may also send the session cookie cross-origin.
 * With `CORS_CREDENTIALED_ORIGINS` unset every allowed origin may; set, only
 * those origins, `APP_URL`, the desktop app and (outside production)
 * localhost do, so a page on another `*.tahti.live` host cannot act with the
 * visitor's session. */
export function isCredentialedOrigin(origin: string): boolean {
  if (!isAllowedOrigin(origin)) return false
  const list = config.corsCredentialedOrigins
  if (!list) return true
  if (list.includes(origin) || origin === config.appUrl || NATIVE_ORIGINS.includes(origin)) {
    return true
  }
  if (!config.isProd) {
    const { hostname } = new URL(origin)
    return hostname === 'localhost' || hostname === '127.0.0.1'
  }
  return false
}
