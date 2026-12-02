// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { beforeEach, describe, expect, it, vi } from 'vitest'

const { enqueue } = vi.hoisted(() => ({ enqueue: vi.fn() }))
vi.mock('./queue.js', () => ({ enqueueTranscodeBackdropVideo: enqueue }))

import { config } from '../config.js'
import { queueBackgroundVideoCopies } from './background-video.js'

const owner = { id: 'user-1', username: 'artist' }
const url = (key: string) => `https://cdn.example/${config.minio.bucket}/${key}`

describe('queueBackgroundVideoCopies', () => {
  beforeEach(() => enqueue.mockReset())

  it('queues copies for a new collection or sound background video of the owner', async () => {
    await queueBackgroundVideoCopies(url('collections/artist/loop.mp4'), null, owner)
    await queueBackgroundVideoCopies(url('releases/user-1/r1/bg.webm'), null, owner)
    expect(enqueue.mock.calls).toEqual([
      ['collections/artist/loop.mp4'],
      ['releases/user-1/r1/bg.webm'],
    ])
  })

  it('skips unchanged, removed, image, channel backdrop and foreign videos', async () => {
    const same = url('collections/artist/loop.mp4')
    await queueBackgroundVideoCopies(same, same, owner)
    await queueBackgroundVideoCopies(null, same, owner)
    await queueBackgroundVideoCopies(url('collections/artist/still.jpg'), null, owner)
    await queueBackgroundVideoCopies(url('channel-backdrops/artist/head.mp4'), null, owner)
    await queueBackgroundVideoCopies(url('collections/someone/loop.mp4'), null, owner)
    await queueBackgroundVideoCopies('https://www.youtube.com/watch?v=x', null, owner)
    expect(enqueue).not.toHaveBeenCalled()
  })
})
