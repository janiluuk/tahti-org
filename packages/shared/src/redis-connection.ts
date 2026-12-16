// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

export interface RedisConnectionOptions {
  host: string
  port: number
  username?: string
  password?: string
  db?: number
  tls?: Record<string, never>
}

/** BullMQ connection options from a `redis://[user:password@]host[:port][/db]`
 * URL, keeping the credentials and database that a bare host/port drops. */
export function redisConnectionFromUrl(
  url: string = process.env.REDIS_URL ?? 'redis://localhost:6379',
): RedisConnectionOptions {
  const parsed = new URL(url)
  const options: RedisConnectionOptions = {
    host: parsed.hostname,
    port: parseInt(parsed.port || '6379', 10),
  }
  const username = decodeURIComponent(parsed.username)
  const password = decodeURIComponent(parsed.password)
  if (username) options.username = username
  if (password) options.password = password
  const db = parseInt(parsed.pathname.replace(/^\//, ''), 10)
  if (Number.isFinite(db) && db > 0) options.db = db
  if (parsed.protocol === 'rediss:') options.tls = {}
  return options
}
