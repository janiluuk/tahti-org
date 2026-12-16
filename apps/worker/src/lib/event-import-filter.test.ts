// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import { importClutterReason } from './event-import-filter.js'

describe('importClutterReason', () => {
  it('drops events whose whole audience is children or families', () => {
    expect(
      importClutterReason({
        title: 'Aarne Alligaattori & Viidakkorumpu - Joulukonsertti',
        audienceIds: ['espoo:a1'],
      }),
    ).toBe('family')
    expect(
      importClutterReason({ title: 'Joulukonsertti', audienceIds: ['yso:p13050', 'yso:p4354'] }),
    ).toBe('family')
  })

  it('keeps an event that also invites adults', () => {
    expect(
      importClutterReason({ title: 'Joulukonsertti', audienceIds: ['espoo:a1', 'yso:p5590'] }),
    ).toBeNull()
  })

  it('drops events capped below 15 and keeps 18+ shows', () => {
    expect(importClutterReason({ title: 'Jumppa-ilta', audienceMaxAge: 6 })).toBe('family')
    expect(
      importClutterReason({
        title: 'FI/LV Metal Madness',
        audienceIds: ['yso:p5590'],
        audienceMaxAge: null,
      }),
    ).toBeNull()
  })

  it('spots children programme words inside Finnish compounds', () => {
    expect(importClutterReason({ title: 'Musiikkisatuhetki: Hiekkalinnan haavelija' })).toBe(
      'family',
    )
    expect(importClutterReason({ title: 'Jamkidsin jouluinen soittopaja' })).toBe('family')
    expect(importClutterReason({ title: 'Disco K-50: Pikkujoulubileet' })).toBeNull()
  })

  it('drops food, drink and wellness fairs but keeps gigs at bars named for them', () => {
    expect(importClutterReason({ title: 'Turku Craft Beer Festival' })).toBe('not-music')
    expect(importClutterReason({ title: 'Hyvinvoima festivaali 2027' })).toBe('not-music')
    expect(importClutterReason({ title: 'Helsingin Olutfestivaali' })).toBe('not-music')
    expect(importClutterReason({ title: 'Street Food Festival Tampere' })).toBe('not-music')
    expect(importClutterReason({ title: 'Viinimessut 2027' })).toBe('not-music')
    expect(
      importClutterReason({ title: 'Towerin jazzlauantai at The Tower Wine and Craft Beer' }),
    ).toBeNull()
    expect(importClutterReason({ title: 'Joulupäivän Karkelot' })).toBeNull()
    expect(importClutterReason({ title: 'Flow Festival 2027' })).toBeNull()
    expect(importClutterReason({ title: 'Savoy JAZZFest at Savoy-teatteri' })).toBeNull()
  })
})
