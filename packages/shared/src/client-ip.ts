// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

/** Client IP from proxy headers (PLAT-062).
 *
 * SEC-014: takes the right-most (nearest-hop) entry, not the left-most.
 * Exactly one reverse proxy fronts the API in every real deployment, and
 * that proxy appends its own observation of the caller to X-Forwarded-For
 * rather than replacing it — so the right-most entry is the one hop that
 * can't be forged by the client, while the left-most is whatever the client
 * put there themselves (e.g. to fake a different IP for rate limits or
 * per-IP bans). For the normal single-entry case both ends of the list are
 * the same value.
 *
 * Production has more than one hop of our own (the edge proxy, then Caddy),
 * each on a private address, so private and loopback entries are skipped from
 * the right and the first public one is the caller. A client cannot forge
 * that entry: anything it sends sits to the left of our proxies' entries. */
function isPrivateHop(ip: string): boolean {
  const v = ip.toLowerCase().replace(/^::ffff:/, '')
  if (v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80:')) return true
  const m = /^(\d+)\.(\d+)\./.exec(v)
  if (!m) return false
  const a = Number(m[1])
  const b = Number(m[2])
  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127)
  )
}

export function clientIpFromHeaders(
  headers: Record<string, string | string[] | undefined>,
  fallback = '',
): string {
  const xff = headers['x-forwarded-for']
  const raw = Array.isArray(xff) ? xff[xff.length - 1] : xff
  if (typeof raw === 'string' && raw.trim()) {
    const parts = raw
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean)
    const firstPublic = [...parts].reverse().find((p) => !isPrivateHop(p))
    const pick = firstPublic ?? parts[parts.length - 1]
    if (pick) return pick
  }

  const realIp = headers['x-real-ip']
  const rip = Array.isArray(realIp) ? realIp[0] : realIp
  if (typeof rip === 'string' && rip.trim()) return rip.trim()

  return fallback
}
