// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import Fastify from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TRUSTED_PROXY_ADDRESSES } from './trusted-proxies.js'

describe('trusted proxy hops', () => {
  const app = Fastify({ trustProxy: TRUSTED_PROXY_ADDRESSES })
  app.get('/ip', async (request) => ({ ip: request.ip }))

  beforeAll(() => app.ready())
  afterAll(() => app.close())

  const ipFor = async (remoteAddress: string, forwardedFor?: string) =>
    (
      await app.inject({
        method: 'GET',
        url: '/ip',
        remoteAddress,
        headers: forwardedFor ? { 'x-forwarded-for': forwardedFor } : {},
      })
    ).json().ip

  it('finds the visitor behind several proxies on the LAN', async () => {
    expect(await ipFor('192.168.2.6', '203.0.113.7, 192.168.2.6, 192.168.2.100')).toBe(
      '203.0.113.7',
    )
  })

  it('ignores addresses a visitor prepends', async () => {
    expect(await ipFor('192.168.2.6', '10.0.0.1, 198.51.100.4, 203.0.113.7, 192.168.2.6')).toBe(
      '203.0.113.7',
    )
  })

  it('does not take X-Forwarded-For from a public peer', async () => {
    expect(await ipFor('198.51.100.20', '203.0.113.7')).toBe('198.51.100.20')
  })

  it('keeps a direct private caller as is', async () => {
    expect(await ipFor('172.28.0.6')).toBe('172.28.0.6')
  })
})
