// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'

vi.mock('../../lib/minio.js', () => ({
  presignedGetUrl: vi.fn(async (key: string) => `https://minio.test/${key}`),
}))

import { prisma } from '@tahti/db'
import { TAHTI_SELECTS_SLUG } from '@tahti/shared'
import { buildApp } from '../../server.js'
import { invalidateCachedJson } from '../../lib/json-cache.js'
import { SELECTS_EXCLUDED_USERNAMES, selectVariedSoundIds } from '../../lib/varied-picks.js'
import {
  cleanupUsersByEmailPrefix,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const PREFIX = 'selects-variety-'

type SavedItem = { soundId: string; position: number; addedById: string }

describe('Tahti Selects picks a varied selection', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let boardCookie: string
  let boardId: string
  let boardChannelId: string
  let albumChannelId: string
  let albumSoundIds: string[] = []
  let selectsChannelId: string
  let saved: SavedItem[] = []
  let soloSoundId: string
  let demoSoundId: string
  let excludedSoundId: string
  let textCoverSoundId: string

  async function playable(channelId: string, title: string) {
    const sound = await prisma.sound.create({
      data: {
        channelId,
        title,
        status: 'READY',
        isPublic: true,
        mp3Key: `${PREFIX}${title}.mp3`,
      },
    })
    return sound.id
  }

  async function rotationChannelIds() {
    const items = await prisma.curatedRotationItem.findMany({
      where: { channelId: selectsChannelId },
      select: { sound: { select: { channelId: true } } },
    })
    return items.map((item) => item.sound.channelId)
  }

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)

    let selectsChannel = await prisma.channel.findUnique({
      where: { slug: TAHTI_SELECTS_SLUG },
      select: { id: true },
    })
    if (!selectsChannel) {
      const selects = await createTestArtist(prisma, {
        email: `${PREFIX}selects@example.com`,
        username: TAHTI_SELECTS_SLUG,
      })
      selectsChannel = { id: selects.channel!.id }
    }
    selectsChannelId = selectsChannel.id
    saved = await prisma.curatedRotationItem.findMany({
      where: { channelId: selectsChannelId },
      select: { soundId: true, position: true, addedById: true },
    })

    const board = await createTestArtist(prisma, {
      email: `${PREFIX}board@example.com`,
      username: `${PREFIX}board`,
      isBoard: true,
      isMember: true,
    })
    boardId = board.id
    boardCookie = await sessionCookieFor(prisma, board.id)
    boardChannelId = board.channel!.id
    await playable(boardChannelId, 'board-own')

    const album = await createTestArtist(prisma, {
      email: `${PREFIX}album@example.com`,
      username: `${PREFIX}album`,
    })
    albumChannelId = album.channel!.id
    albumSoundIds = []
    for (const n of [1, 2, 3]) {
      albumSoundIds.push(await playable(albumChannelId, `untitled-${n}`))
    }

    const solo = await createTestArtist(prisma, {
      email: `${PREFIX}solo@example.com`,
      username: `${PREFIX}solo`,
    })
    soloSoundId = await playable(solo.channel!.id, 'solo-single')

    const demo = await createTestArtist(prisma, {
      email: `${PREFIX}demo@example.com`,
      username: `${PREFIX}demo`,
      displayName: 'Demo Artist [BETA]',
    })
    demoSoundId = await playable(demo.channel!.id, 'demo-take')

    const excluded = await createTestArtist(prisma, {
      email: `${PREFIX}excluded@example.com`,
      username: SELECTS_EXCLUDED_USERNAMES[0]!,
    })
    excludedSoundId = await playable(excluded.channel!.id, 'excluded-take')

    const textCover = await createTestArtist(prisma, {
      email: `${PREFIX}text-cover@example.com`,
      username: `${PREFIX}text-cover`,
    })
    textCoverSoundId = await playable(textCover.channel!.id, 'text-cover-take')
    await prisma.sound.update({
      where: { id: textCoverSoundId },
      data: { bannerUrl: `https://cdn.test/tahti/archive/${PREFIX}text-cover/cover.svg` },
    })
  })

  afterAll(async () => {
    await prisma.curatedRotationItem.deleteMany({ where: { channelId: selectsChannelId } })
    if (saved.length > 0) {
      await prisma.curatedRotationItem.createMany({
        data: saved.map((item) => ({ ...item, channelId: selectsChannelId })),
        skipDuplicates: true,
      })
    }
    await invalidateCachedJson('tahti-selects:gallery')
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('admin browse finds tracks by the artist account, not only the title', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/admin/tahti-radio/browse?q=${PREFIX}album`,
      headers: { cookie: boardCookie },
    })
    expect(res.statusCode).toBe(200)
    const ids = (res.json().items as Array<{ id: string }>).map((item) => item.id)
    expect(ids).toEqual(expect.arrayContaining(albumSoundIds))
  })

  it('fill rotation takes one track per artist and skips the admin’s own tracks', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/tahti-selects/generate',
      headers: { cookie: boardCookie },
      payload: { mode: 'replace' },
    })
    expect(res.statusCode).toBe(200)
    const channels = await rotationChannelIds()
    expect(channels.length).toBeGreaterThan(0)
    expect(new Set(channels).size).toBe(channels.length)
    expect(channels).not.toContain(boardChannelId)
  })

  it('the gallery tops a short rotation up from other artists', async () => {
    await prisma.curatedRotationItem.deleteMany({ where: { channelId: selectsChannelId } })
    await prisma.curatedRotationItem.create({
      data: {
        channelId: selectsChannelId,
        soundId: albumSoundIds[0]!,
        position: 0,
        addedById: boardId,
      },
    })
    await invalidateCachedJson('tahti-selects:gallery')

    const res = await app.inject({ method: 'GET', url: '/api/v1/tahti-selects/gallery' })
    expect(res.statusCode).toBe(200)
    const ids = (res.json().items as Array<{ soundId: string }>).map((item) => item.soundId)
    expect(ids[0]).toBe(albumSoundIds[0])
    expect(ids.length).toBeGreaterThan(1)
    expect(ids).not.toContain(albumSoundIds[1])
    expect(ids).not.toContain(albumSoundIds[2])
  })

  it('keeps demo profiles but never picks an excluded artist', async () => {
    const ids = await selectVariedSoundIds(prisma, { limit: 500 })
    expect(ids).toEqual(expect.arrayContaining([soloSoundId, demoSoundId, textCoverSoundId]))
    expect(ids).not.toContain(excludedSoundId)
  })

  it('the gallery shows the default artwork instead of a generated text cover', async () => {
    await prisma.curatedRotationItem.deleteMany({ where: { channelId: selectsChannelId } })
    await prisma.curatedRotationItem.create({
      data: {
        channelId: selectsChannelId,
        soundId: textCoverSoundId,
        position: 0,
        addedById: boardId,
      },
    })
    await invalidateCachedJson('tahti-selects:gallery')

    const res = await app.inject({ method: 'GET', url: '/api/v1/tahti-selects/gallery' })
    const first = (res.json().items as Array<{ soundId: string; bannerUrl: string | null }>)[0]
    expect(first).toMatchObject({ soundId: textCoverSoundId, bannerUrl: null })
  })
})
