// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it, vi } from 'vitest'
import { attachNotificationImages } from './notification-images.js'

vi.mock('./release-artwork.js', () => ({
  resolveReleaseArtworkUrl: vi.fn(async (release: { artworkUrl: string | null }) => {
    return release.artworkUrl
  }),
}))

describe('attachNotificationImages', () => {
  it('keeps a stored imageUrl and fills missing track covers from the url', async () => {
    const prisma = {
      sound: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'sound-1', bannerUrl: 'https://cdn.example/a.jpg' },
          { id: 'sound-2', bannerUrl: null },
        ]),
      },
      release: { findMany: vi.fn().mockResolvedValue([]) },
      listeningParty: { findMany: vi.fn().mockResolvedValue([]) },
    }

    const rows = await attachNotificationImages(prisma as never, [
      {
        id: 'n1',
        imageUrl: 'https://cdn.example/stored.jpg',
        url: '/t/sound-1',
      },
      {
        id: 'n2',
        imageUrl: null,
        url: '/t/sound-1',
      },
      {
        id: 'n3',
        imageUrl: null,
        url: '/t/sound-2',
      },
      {
        id: 'n4',
        imageUrl: null,
        url: '/u/someone',
      },
    ])

    expect(rows[0]!.imageUrl).toBe('https://cdn.example/stored.jpg')
    expect(rows[1]!.imageUrl).toBe('https://cdn.example/a.jpg')
    expect(rows[2]!.imageUrl).toBeNull()
    expect(rows[3]!.imageUrl).toBeNull()
    expect(prisma.sound.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['sound-1', 'sound-2'] } },
      select: { id: true, bannerUrl: true },
    })
  })

  it('fills release and listening-party covers', async () => {
    const prisma = {
      sound: { findMany: vi.fn().mockResolvedValue([]) },
      release: {
        findMany: vi.fn().mockResolvedValue([
          {
            smartLinkSlug: 'polar-static',
            artworkUrl: 'https://cdn.example/release.jpg',
            artworkKey: null,
          },
        ]),
      },
      listeningParty: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'party-1',
            release: { artworkUrl: 'https://cdn.example/party.jpg', artworkKey: null },
          },
        ]),
      },
    }

    const rows = await attachNotificationImages(prisma as never, [
      { id: 'n1', imageUrl: null, url: '/r/polar-static' },
      { id: 'n2', imageUrl: null, url: '/party/party-1' },
      { id: 'n3', imageUrl: null, url: '/studio/sounds/snd-9' },
    ])

    expect(rows[0]!.imageUrl).toBe('https://cdn.example/release.jpg')
    expect(rows[1]!.imageUrl).toBe('https://cdn.example/party.jpg')
    expect(prisma.sound.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['snd-9'] } },
      select: { id: true, bannerUrl: true },
    })
  })
})
