// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

const LINK_HOSTS = new Set([
  'soundcloud.com',
  'www.soundcloud.com',
  'm.soundcloud.com',
  'on.soundcloud.com',
])

const RESERVED = new Set([
  'you',
  'discover',
  'stream',
  'upload',
  'search',
  'settings',
  'messages',
  'notifications',
  'pages',
  'charts',
  'popular',
  'tracks',
  'sets',
  'people',
])

/**
 * SoundCloud profile handle from a pasted URL or bare permalink
 * (`yani-ho`, `https://soundcloud.com/yani-ho`).
 */
export function parseSoundcloudUsername(input: string): string | null {
  const trimmed = input.trim()
  if (!trimmed) return null
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed)
      ? trimmed
      : `https://soundcloud.com/${trimmed.replace(/^\/+/, '')}`
    const url = new URL(withScheme)
    if (url.protocol !== 'https:' || !LINK_HOSTS.has(url.hostname.toLowerCase())) {
      return null
    }
    const part = url.pathname.split('/').filter(Boolean)[0]
    if (!part) return null
    const handle = decodeURIComponent(part)
    if (RESERVED.has(handle.toLowerCase())) return null
    if (!/^[a-zA-Z0-9_-]+$/.test(handle)) return null
    return handle
  } catch {
    return /^[a-zA-Z0-9_-]+$/.test(trimmed) ? trimmed : null
  }
}
