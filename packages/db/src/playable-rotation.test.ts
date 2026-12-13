// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, vi } from 'vitest'
import { filterRotationReady, rotationReadiness } from './playable-rotation.js'

const prismaWith = (sound: { mp3Key: string | null; flacKey: string | null } | null) =>
  ({ sound: { findFirst: vi.fn(async () => sound) } }) as never

describe('rotationReadiness', () => {
  it('is not-playable when the database rejects the sound', async () => {
    const exists = vi.fn(async () => true)
    expect(await rotationReadiness(prismaWith(null), 's1', exists)).toBe('not-playable')
    expect(exists).not.toHaveBeenCalled()
  })

  it('is ready when storage confirms either playback file', async () => {
    const prisma = prismaWith({ mp3Key: 'a.mp3', flacKey: 'a.flac' })
    expect(await rotationReadiness(prisma, 's1', async (k) => k === 'a.mp3')).toBe('ready')
  })

  it('requires the sound to be public unless the caller publishes it', async () => {
    const findFirst = vi.fn(async (_args: { where: Record<string, unknown> }) => ({
      mp3Key: 'a.mp3',
      flacKey: null,
    }))
    const prisma = { sound: { findFirst } } as never
    await rotationReadiness(prisma, 's1', async () => true)
    await rotationReadiness(prisma, 's1', async () => true, { publishing: true })
    const [strict, publishing] = findFirst.mock.calls.map(([args]) => args.where)
    expect(strict.isPublic).toBe(true)
    expect(publishing.isPublic).toBeUndefined()
    expect(publishing.status).toBe('READY')
    expect(publishing.unplayableAt).toBeNull()
  })

  it('is missing-audio when every playback file is gone (404)', async () => {
    const prisma = prismaWith({ mp3Key: 'a.mp3', flacKey: null })
    expect(await rotationReadiness(prisma, 's1', async () => false)).toBe('missing-audio')
  })

  it('is unverified when storage cannot answer', async () => {
    const prisma = prismaWith({ mp3Key: 'a.mp3', flacKey: null })
    expect(await rotationReadiness(prisma, 's1', async () => null)).toBe('unverified')
  })
})

describe('filterRotationReady', () => {
  it('keeps only the ready sounds, in order', async () => {
    const prisma = {
      sound: {
        findFirst: vi.fn(async ({ where }: { where: { id: string } }) =>
          where.id === 'gone' ? null : { mp3Key: `${where.id}.mp3`, flacKey: null },
        ),
      },
    } as never
    const ready = await filterRotationReady(prisma, ['a', 'gone', 'b'], async (k) => k !== 'b.mp3')
    expect(ready).toEqual(['a'])
  })
})
