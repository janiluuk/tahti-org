// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { createClient, type RedisClientType } from 'redis'

export function redisUrl(): string {
  return process.env.REDIS_URL ?? 'redis://localhost:6379'
}

let client: RedisClientType | null = null
let connecting: Promise<RedisClientType> | null = null

/**
 * The worker's one shared Redis connection, opened on first use. node-redis
 * reconnects by itself, so callers must not `quit()` or `disconnect()` it;
 * `closeSharedRedis` does that once at shutdown. A failed connect is not
 * cached: the next call tries again.
 */
export async function getSharedRedis(): Promise<RedisClientType> {
  if (client?.isOpen) return client
  if (!connecting) {
    connecting = (async () => {
      const next: RedisClientType = createClient({ url: redisUrl() })
      next.on('error', (err) => {
        console.error('[worker] redis error:', err)
      })
      try {
        await next.connect()
      } catch (err) {
        connecting = null
        throw err
      }
      client = next
      return next
    })()
  }
  return connecting
}

export async function closeSharedRedis(): Promise<void> {
  const open = client
  client = null
  connecting = null
  if (open?.isOpen) await open.quit().catch(() => undefined)
}
