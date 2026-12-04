// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import { parseSoundcloudUsername } from './soundcloud-username.js'

describe('parseSoundcloudUsername', () => {
  it('accepts a bare handle and profile URLs', () => {
    expect(parseSoundcloudUsername('yani-ho')).toBe('yani-ho')
    expect(parseSoundcloudUsername('https://soundcloud.com/yani-ho')).toBe('yani-ho')
    expect(parseSoundcloudUsername('https://soundcloud.com/yani-ho/tracks')).toBe('yani-ho')
    expect(parseSoundcloudUsername('https://m.soundcloud.com/yani-ho/')).toBe('yani-ho')
  })

  it('rejects empty, reserved, and foreign hosts', () => {
    expect(parseSoundcloudUsername('')).toBeNull()
    expect(parseSoundcloudUsername('https://soundcloud.com/discover')).toBeNull()
    expect(parseSoundcloudUsername('https://hearthis.at/yani-ho')).toBeNull()
  })
})
