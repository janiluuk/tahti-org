// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import { clientIpFromHeaders } from './client-ip.js'

describe('clientIpFromHeaders', () => {
  it('returns the right-most public X-Forwarded-For address', () => {
    expect(
      clientIpFromHeaders({ 'x-forwarded-for': '203.0.113.1, 198.51.100.7' }, '127.0.0.1'),
    ).toBe('198.51.100.7')
  })

  it('skips our own private proxy hops from the right', () => {
    expect(
      clientIpFromHeaders(
        { 'x-forwarded-for': '198.51.100.9, 203.0.113.1, 192.168.2.6' },
        '127.0.0.1',
      ),
    ).toBe('203.0.113.1')
    expect(
      clientIpFromHeaders({ 'x-forwarded-for': '203.0.113.1, 172.28.0.6, ::ffff:10.0.0.1' }, ''),
    ).toBe('203.0.113.1')
  })

  it('keeps the nearest hop when every entry is private', () => {
    expect(clientIpFromHeaders({ 'x-forwarded-for': '10.0.0.2, 192.168.2.6' }, '127.0.0.1')).toBe(
      '192.168.2.6',
    )
  })

  it('falls back to X-Real-IP then socket IP', () => {
    expect(clientIpFromHeaders({ 'x-real-ip': '198.51.100.2' }, '127.0.0.1')).toBe('198.51.100.2')
    expect(clientIpFromHeaders({}, '127.0.0.1')).toBe('127.0.0.1')
  })
})
