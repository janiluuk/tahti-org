// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { privateHlsSlugFromPath, verifyPrivateHlsMount } from './private-hls-signed-url.js'

export type HlsAccess =
  | { ok: true; path: string; signature: { md5: string; expires: number } | null }
  | { ok: false; status: 400 | 403; reason: string }

/**
 * Whether the edge may serve one live HLS request (option A). Without a
 * signing secret everything is open (hide-by-URL only). A channel with no
 * running PRIVATE broadcast is open. A PRIVATE one needs a valid `md5` +
 * `expires` for the path or for a playlist in the same directory.
 */
export async function checkHlsAccess(
  prisma: PrismaClient,
  rawUri: string,
  secret: string | null,
): Promise<HlsAccess> {
  if (!rawUri) return { ok: false, status: 400, reason: 'uri required' }
  let path: string
  let md5: string | null
  let expiresRaw: string | null
  try {
    const url = new URL(rawUri, 'http://hls.local')
    path = url.pathname
    md5 = url.searchParams.get('md5')
    expiresRaw = url.searchParams.get('expires')
  } catch {
    return { ok: false, status: 400, reason: 'invalid uri' }
  }
  const signature =
    md5 && expiresRaw && Number.isFinite(Number(expiresRaw))
      ? { md5, expires: Number(expiresRaw) }
      : null
  if (!secret) return { ok: true, path, signature: null }

  const slug = privateHlsSlugFromPath(path)
  if (!slug) return { ok: false, status: 403, reason: 'denied' }
  const channel = await prisma.channel.findFirst({
    where: { slug },
    select: {
      broadcasts: {
        where: { endedAt: null, visibility: 'PRIVATE' },
        select: { id: true },
        take: 1,
      },
    },
  })
  if (!channel) return { ok: false, status: 403, reason: 'denied' }
  if (channel.broadcasts.length === 0) return { ok: true, path, signature: null }
  if (!signature) return { ok: false, status: 403, reason: 'unsigned' }
  if (!verifyPrivateHlsMount(path, secret, signature.md5, signature.expires)) {
    return { ok: false, status: 403, reason: 'invalid' }
  }
  return { ok: true, path, signature }
}

/** The URI the edge asked about: Caddy's `X-Forwarded-Uri`, else `?uri=`. */
export function forwardedHlsUri(
  headers: Record<string, string | string[] | undefined>,
  query: unknown,
): string {
  const forwarded = headers['x-forwarded-uri']
  if (typeof forwarded === 'string' && forwarded.length > 0) return forwarded
  const uri = (query as { uri?: unknown } | null)?.uri
  return typeof uri === 'string' ? uri : ''
}
