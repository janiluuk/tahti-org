// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

// PLAT-063: fetch per-country HLS listener counts from Redis geo hashes.

import { hlsListenerGeoRedisKey } from '@tahti/shared'

const ALL_CHANNELS_PATTERN = hlsListenerGeoRedisKey('*', '*')
import { getRedisClient } from './redis.js'

/** Aggregate HLS listener counts by country for a channel slug over UTC dates. */
export async function fetchMeasuredHlsListenersByCountry(
  slug: string,
  dates: string[],
): Promise<Record<string, number>> {
  const client = await getRedisClient()
  if (!client) return {}

  const totals: Record<string, number> = {}
  await Promise.all(
    dates.map(async (date) => {
      const raw = await client.hGetAll(hlsListenerGeoRedisKey(slug, date))
      for (const [cc, val] of Object.entries(raw)) {
        totals[cc] = (totals[cc] ?? 0) + (parseInt(val, 10) || 0)
      }
    }),
  )
  return totals
}

/** Aggregate HLS listener counts by country across every channel over UTC dates. */
export async function fetchAllHlsListenersByCountry(
  dates: string[],
): Promise<Record<string, number>> {
  const client = await getRedisClient()
  if (!client) return {}

  const wanted = new Set(dates)
  const keys: string[] = []
  for await (const batch of client.scanIterator({ MATCH: ALL_CHANNELS_PATTERN, COUNT: 500 })) {
    for (const key of Array.isArray(batch) ? batch : [batch]) {
      if (wanted.has(key.slice(key.lastIndexOf(':') + 1))) keys.push(key)
    }
  }

  const totals: Record<string, number> = {}
  await Promise.all(
    keys.map(async (key) => {
      const raw = await client.hGetAll(key)
      for (const [cc, val] of Object.entries(raw)) {
        totals[cc] = (totals[cc] ?? 0) + (parseInt(val, 10) || 0)
      }
    }),
  )
  return totals
}
