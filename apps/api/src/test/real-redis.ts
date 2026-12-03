// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { config } from '../config.js'
import { closeRedisClient, getRedisClient } from '../lib/redis.js'

/** True when the run has a Redis to talk to (CI and the local test stack set
 * REDIS_URL); cache tests skip themselves otherwise. */
export const hasTestRedis = Boolean(process.env.REDIS_URL)

/** Lets this test file use the real Redis at REDIS_URL. `getRedisClient`
 * returns null under NODE_ENV=test so every other test runs uncached; call
 * the returned function to go back to that. */
export async function useRealRedis(): Promise<() => Promise<void>> {
  const nodeEnvBefore = config.nodeEnv
  config.nodeEnv = 'development'
  await closeRedisClient()
  return async () => {
    await closeRedisClient()
    config.nodeEnv = nodeEnvBefore
  }
}

/** Deletes every key starting with `prefix` from the test Redis. */
export async function deleteRedisKeys(prefix: string): Promise<void> {
  const redis = await getRedisClient()
  if (!redis) return
  const keys = await redis.keys(`${prefix}*`)
  if (keys.length > 0) await redis.del(keys)
}
