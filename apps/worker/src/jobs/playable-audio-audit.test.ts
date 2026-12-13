// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, vi, beforeEach } from 'vitest'

const { prismaMock, quarantineUnplayableSound } = vi.hoisted(() => ({
  prismaMock: {
    curatedRotationItem: { findMany: vi.fn() },
    sound: { findMany: vi.fn(), update: vi.fn() },
  },
  quarantineUnplayableSound: vi.fn(async () => 'quarantined'),
}))

vi.mock('@tahti/db', () => ({
  quarantineUnplayableSound,
}))
vi.mock('../lib/minio.js', () => ({ objectExists: vi.fn() }))

import { processPlayableAudioAuditJob } from './playable-audio-audit.js'

const sounds = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `s${i}`, mp3Key: `k${i}.mp3`, flacKey: null }))

describe('processPlayableAudioAuditJob', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    prismaMock.curatedRotationItem.findMany.mockResolvedValue([{ soundId: 's3' }])
  })

  it('takes tracks whose file is gone out of play, and only those', async () => {
    prismaMock.sound.findMany.mockResolvedValue(sounds(20))
    const result = await processPlayableAudioAuditJob(prismaMock as never, async (key) =>
      key === 'k3.mp3' ? false : key === 'k4.mp3' ? null : true,
    )
    expect(result).toMatchObject({
      checked: 20,
      missing: 1,
      quarantined: 1,
      skippedAsOutage: false,
    })
    expect(quarantineUnplayableSound).toHaveBeenCalledWith(
      prismaMock,
      's3',
      expect.stringMatching(/missing/),
    )
  })

  it('repairs a track whose flac vanished when its mp3 still exists', async () => {
    prismaMock.sound.findMany.mockResolvedValue([
      { id: 's-half', mp3Key: 'good.mp3', flacKey: 'gone.flac' },
      { id: 's-ok', mp3Key: 'ok.mp3', flacKey: null },
    ])
    const result = await processPlayableAudioAuditJob(prismaMock as never, async (key) =>
      key === 'gone.flac' ? false : true,
    )
    expect(result).toMatchObject({
      checked: 2,
      missing: 0,
      repaired: 1,
      quarantined: 0,
      skippedAsOutage: false,
    })
    expect(prismaMock.sound.update).toHaveBeenCalledWith({
      where: { id: 's-half' },
      data: { flacKey: null },
    })
    expect(quarantineUnplayableSound).not.toHaveBeenCalled()
  })

  it('takes nothing down when many files vanish at once (storage outage)', async () => {
    prismaMock.sound.findMany.mockResolvedValue(sounds(30))
    const result = await processPlayableAudioAuditJob(prismaMock as never, async () => false)
    expect(result).toMatchObject({ missing: 30, quarantined: 0, skippedAsOutage: true })
    expect(quarantineUnplayableSound).not.toHaveBeenCalled()
  })
})
