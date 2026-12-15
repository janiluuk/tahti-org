// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import { redisConnectionFromUrl } from './redis-connection.js'

describe('redisConnectionFromUrl', () => {
  it('reads host and port', () => {
    expect(redisConnectionFromUrl('redis://redis:6379')).toEqual({ host: 'redis', port: 6379 })
  })

  it('defaults the port', () => {
    expect(redisConnectionFromUrl('redis://192.168.2.100')).toEqual({
      host: '192.168.2.100',
      port: 6379,
    })
  })

  it('keeps a password-only URL', () => {
    expect(redisConnectionFromUrl('redis://:s%2Fcret@192.168.2.100:16379')).toEqual({
      host: '192.168.2.100',
      port: 16379,
      password: 's/cret',
    })
  })

  it('treats an empty password as none', () => {
    expect(redisConnectionFromUrl('redis://:@redis:6379')).toEqual({ host: 'redis', port: 6379 })
  })

  it('keeps a user, database and TLS', () => {
    expect(redisConnectionFromUrl('rediss://worker:pw@cache.example:6380/2')).toEqual({
      host: 'cache.example',
      port: 6380,
      username: 'worker',
      password: 'pw',
      db: 2,
      tls: {},
    })
  })
})
