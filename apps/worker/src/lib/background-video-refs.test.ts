// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '@tahti/db'
import { referencedBackgroundVideoKeys } from './background-video-refs.js'

const PREFIX = `bgvidrefs${Date.now()}`
const BASE = 'https://cdn.tahti.live/tahti'

beforeAll(async () => {
  const user = await prisma.user.create({
    data: {
      email: `${PREFIX}@example.com`,
      username: PREFIX,
      displayName: 'Background Videos',
      passwordHash: 'x',
      backdropUrl: `${BASE}/media/${PREFIX}/profile.MOV`,
    },
  })
  const channel = await prisma.channel.create({
    data: {
      userId: user.id,
      slug: PREFIX,
      liveSourceMount: `/${PREFIX}`,
      liveSourcePass: 'x',
      liveSourcePassHash: 'x',
      rtmpStreamKey: PREFIX,
      rtmpStreamKeyHash: PREFIX,
      videoBackgroundUrl: `${BASE}/channel-backdrops/${PREFIX}/head.mp4`,
    },
  })
  await prisma.collection.create({
    data: {
      userId: user.id,
      slug: PREFIX,
      name: 'Loops',
      videoBackgroundUrl: `https://cdn.tahti.live/collections/${PREFIX}/loop.webm`,
      backdropUrl: `${BASE}/collections/${PREFIX}/still.jpg`,
    },
  })
  await prisma.sound.create({
    data: {
      channelId: channel.id,
      title: 'Track',
      backgroundUrl: `${BASE}/sound/${PREFIX}/bg.mp4`,
    },
  })
})

afterAll(async () => {
  await prisma.user.deleteMany({ where: { username: PREFIX } })
  await prisma.$disconnect()
})

describe('referencedBackgroundVideoKeys', () => {
  it('collects stored video keys from every background column', async () => {
    const keys = await referencedBackgroundVideoKeys(prisma, 'tahti')
    const mine = [...keys].filter((key) => key.includes(PREFIX)).sort()
    expect(mine).toEqual([
      `channel-backdrops/${PREFIX}/head.mp4`,
      `collections/${PREFIX}/loop.webm`,
      `media/${PREFIX}/profile.MOV`,
      `sound/${PREFIX}/bg.mp4`,
    ])
  })
})
