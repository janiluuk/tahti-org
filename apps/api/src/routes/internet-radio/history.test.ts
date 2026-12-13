// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { prisma, recordInternetRadioPlay } from '@tahti/db'
import { buildApp } from '../../server.js'

const URL_ = 'https://www.radiohelsinki.fi/ohjelmakartta/?history-test'

const feed = (artist: string, song: string) =>
  JSON.stringify({
    programs: { current: { program_title: 'CADIA' } },
    last_playing: [{ artist, song }],
  })

describe('internet radio history', () => {
  let app: Awaited<ReturnType<typeof buildApp>>

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await prisma.internetRadioPlay.deleteMany({ where: { programmingUrl: URL_ } })
  })

  afterAll(async () => {
    await prisma.internetRadioPlay.deleteMany({ where: { programmingUrl: URL_ } })
    await app.close()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const nowPlaying = () =>
    app.inject({
      method: 'GET',
      url: `/api/v1/internet-radio/now-playing?url=${encodeURIComponent(URL_)}`,
    })

  it('stores each new track the station reports, once', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(feed('Bloc Party', 'Helicopter')))),
    )
    await nowPlaying()
    await nowPlaying()
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(feed('Mew', 'Comforting Sounds')))),
    )
    await nowPlaying()

    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/internet-radio/history?url=${encodeURIComponent(URL_)}`,
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().plays.map((p: { artist: string }) => p.artist)).toEqual([
      'Mew — Comforting Sounds',
      'Bloc Party — Helicopter',
    ])
  })

  it('never answers for an address it has no parser for', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/internet-radio/history?url=${encodeURIComponent('https://example.com/x')}`,
    })
    expect(res.statusCode).toBe(404)
  })

  it('forgets plays older than a week and skips empty reports', async () => {
    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
    await prisma.internetRadioPlay.create({
      data: { programmingUrl: URL_, title: 'old', artist: 'old', playedAt: old },
    })
    expect(await recordInternetRadioPlay(prisma, URL_, { title: null, artist: ' ' })).toBe(false)
    expect(await recordInternetRadioPlay(prisma, URL_, { title: 'CADIA', artist: 'New' })).toBe(
      true,
    )
    expect(
      await prisma.internetRadioPlay.count({ where: { programmingUrl: URL_, title: 'old' } }),
    ).toBe(0)
  })
})
