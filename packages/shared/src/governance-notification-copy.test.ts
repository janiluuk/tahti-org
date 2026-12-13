// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import { governanceNoticeCopy } from './governance-notification-copy.js'

describe('governanceNoticeCopy', () => {
  it('writes a motion opening in English and Finnish', () => {
    const notice = {
      kind: 'motion-opened' as const,
      title: 'Grant formula',
      closeAt: new Date('2026-12-24T12:00:00Z'),
    }
    expect(governanceNoticeCopy('en', notice)).toEqual({
      title: 'A motion is open for voting',
      body: '"Grant formula" is open until 2026-12-24.',
    })
    expect(governanceNoticeCopy('fi', notice)).toEqual({
      title: 'Esitys on avattu äänestykseen',
      body: '"Grant formula" on avoinna 24.12.2026 asti.',
    })
  })

  it('tells a candidate whether they were elected', () => {
    expect(
      governanceNoticeCopy('fi', { kind: 'election-result', title: 'Hallitus 2027', elected: true })
        .title,
    ).toBe('Sinut valittiin')
    expect(
      governanceNoticeCopy('en', { kind: 'election-result', title: 'Board 2027', elected: false })
        .title,
    ).toBe('An election you stood in is decided')
  })
})
