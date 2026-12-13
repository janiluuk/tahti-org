// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, vi, beforeEach } from 'vitest'

const { prismaMock, quarantineUnplayableSound } = vi.hoisted(() => ({
  prismaMock: {
    curatedRotationItem: { deleteMany: vi.fn() },
    sound: { findMany: vi.fn(), update: vi.fn() },
  },
  quarantineUnplayableSound: vi.fn(async () => 'quarantined'),
}))

vi.mock('@tahti/db', () => ({
  quarantineUnplayableSound,
  playableRotationSoundWhere: { isPublic: true, status: 'READY' },
}))
vi.mock('../lib/minio.js', () => ({ objectExists: vi.fn() }))

import { processRotationAudioAuditJob } from './rotation-audio-audit.js'

const rotationSounds = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `s${i}`, mp3Key: `k${i}.mp3`, flacKey: null }))

describe('processRotationAudioAuditJob', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    prismaMock.curatedRotationItem.deleteMany.mockResolvedValue({ count: 0 })
  })

  it('takes out only the rotation tracks whose file is gone', async () => {
    prismaMock.sound.findMany.mockResolvedValue(rotationSounds(6))
    const result = await processRotationAudioAuditJob(prismaMock as never, async (key) =>
      key === 'k2.mp3' ? false : true,
    )
    expect(quarantineUnplayableSound).toHaveBeenCalledTimes(1)
    expect(quarantineUnplayableSound).toHaveBeenCalledWith(
      prismaMock,
      's2',
      expect.stringContaining('missing from storage'),
    )
    expect(result).toMatchObject({ checked: 6, missing: 1, quarantined: 1, skippedAsOutage: false })
  })

  it('drops rotation rows whose sound is no longer playable', async () => {
    prismaMock.sound.findMany.mockResolvedValue([])
    prismaMock.curatedRotationItem.deleteMany.mockResolvedValue({ count: 2 })
    const result = await processRotationAudioAuditJob(prismaMock as never, async () => true)
    expect(prismaMock.curatedRotationItem.deleteMany).toHaveBeenCalledWith({
      where: { sound: { NOT: { isPublic: true, status: 'READY' } } },
    })
    expect(result.removedNotPlayable).toBe(2)
  })

  it('clears a dead flac key when the mp3 is still there, without quarantining', async () => {
    prismaMock.sound.findMany.mockResolvedValue([
      { id: 's0', mp3Key: 'k0.mp3', flacKey: 'k0.flac' },
    ])
    const result = await processRotationAudioAuditJob(prismaMock as never, async (key) =>
      key === 'k0.flac' ? false : true,
    )
    expect(prismaMock.sound.update).toHaveBeenCalledWith({
      where: { id: 's0' },
      data: { flacKey: null },
    })
    expect(quarantineUnplayableSound).not.toHaveBeenCalled()
    expect(result).toMatchObject({ repaired: 1, quarantined: 0 })
  })

  it('takes nothing out of rotation during a storage outage', async () => {
    prismaMock.sound.findMany.mockResolvedValue(rotationSounds(5))
    const result = await processRotationAudioAuditJob(prismaMock as never, async () => false)
    expect(quarantineUnplayableSound).not.toHaveBeenCalled()
    expect(result).toMatchObject({ missing: 5, quarantined: 0, skippedAsOutage: true })
  })

  it('does not treat unreachable storage as missing files', async () => {
    prismaMock.sound.findMany.mockResolvedValue(rotationSounds(4))
    const result = await processRotationAudioAuditJob(prismaMock as never, async () => null)
    expect(quarantineUnplayableSound).not.toHaveBeenCalled()
    expect(result).toMatchObject({ missing: 0, quarantined: 0, skippedAsOutage: false })
  })
})
