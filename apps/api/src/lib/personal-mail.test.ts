// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import { extractAddress, personalMailAddress, personalMailBlock } from './personal-mail.js'

const base = {
  username: 'aino',
  isBoard: false,
  hasChannel: true,
  personalMailAt: null,
  personalMailPassEnc: null,
}

describe('personalMailBlock', () => {
  it('lets artists with a channel and board members activate', () => {
    expect(personalMailBlock(base)).toBeNull()
    expect(personalMailBlock({ ...base, hasChannel: false, isBoard: true })).toBeNull()
  })

  it('keeps listeners out', () => {
    expect(personalMailBlock({ ...base, hasChannel: false })).toBe('not-eligible')
  })

  it('never hands out public aliases, system names or odd addresses', () => {
    for (const username of [
      'support',
      'board',
      'postmaster',
      'noreply',
      'support-desk',
      '-x',
      'a..',
    ]) {
      expect(personalMailBlock({ ...base, username })).toBe('reserved-name')
    }
  })
})

describe('addresses', () => {
  it('lower-cases the username on the Tahti domain', () => {
    expect(personalMailAddress('Aino-K')).toBe('aino-k@tahti.live')
  })

  it('reads the reply address from a From header', () => {
    expect(extractAddress('Fan <fan@example.com>')).toBe('fan@example.com')
    expect(extractAddress('fan@example.com')).toBe('fan@example.com')
    expect(extractAddress('Nobody')).toBeNull()
  })
})
