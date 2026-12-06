// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import { varyBetaAvatarPresetUrl, varyBetaPresetUrl } from './vary-beta-artwork-presets.js'

describe('vary-beta artwork presets', () => {
  it('pads preset filenames 01–16', () => {
    expect(varyBetaPresetUrl(1)).toMatch(/artwork-01\.webp$/)
    expect(varyBetaPresetUrl(16)).toMatch(/artwork-16\.webp$/)
    expect(varyBetaPresetUrl(17)).toMatch(/artwork-01\.webp$/)
  })

  it('offsets avatars from the hero cover index', () => {
    expect(varyBetaAvatarPresetUrl(0)).not.toBe(varyBetaPresetUrl(1))
    expect(varyBetaAvatarPresetUrl(0)).toMatch(/artwork-09\.webp$/)
    expect(varyBetaAvatarPresetUrl(1)).toMatch(/artwork-10\.webp$/)
  })
})
