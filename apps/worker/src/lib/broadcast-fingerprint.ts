// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { broadcastFingerprintRedisKey, type LiveFingerprintSegment } from '@tahti/shared'
import { getSharedRedis } from './redis.js'

export async function fetchBroadcastFingerprintSegments(
  broadcastId: string,
): Promise<LiveFingerprintSegment[]> {
  const client = await getSharedRedis()
  const rows = await client.lRange(broadcastFingerprintRedisKey(broadcastId), 0, -1)
  const segments: LiveFingerprintSegment[] = []
  for (const row of rows) {
    try {
      segments.push(JSON.parse(row) as LiveFingerprintSegment)
    } catch {
      // skip corrupt entries
    }
  }
  return segments
}

export async function clearBroadcastFingerprintSegments(broadcastId: string): Promise<void> {
  const client = await getSharedRedis()
  await client.del(broadcastFingerprintRedisKey(broadcastId))
}
