// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import { config } from '../../config.js'
import { createReadySound, createTestArtist } from '../../test/helpers.js'

const PREFIX = 'fallback-ai-dj-'

describe('GET /internal/channels/:channelId/fallback.m3u — AI DJ', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let channelId: string
  let slug: string
  let trackId: string

  const fetchM3u = async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/internal/channels/${channelId}/fallback.m3u`,
      headers: { authorization: `Bearer ${config.internalSecret}` },
    })
    expect(res.statusCode).toBe(200)
    return res.body
  }

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}station@example.com`,
      username: `${PREFIX}station`,
      tier: 'ARTIST',
    })
    channelId = artist.channel!.id
    slug = artist.channel!.slug
    await prisma.channel.update({ where: { id: channelId }, data: { announcementsEnabled: false } })
    trackId = (await createReadySound(prisma, channelId, 'Atmos')).id
    await prisma.aiDjSegment.create({
      data: {
        channelId,
        kind: 'TRACK_INTRO',
        text: 'Up next, Atmos.',
        facts: {},
        status: 'APPROVED',
        renderStatus: 'READY',
        audioKey: `ai-dj/${channelId}/intro.mp3`,
        durationSec: 6,
        targetSoundId: trackId,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    })
    await prisma.aiDjSegment.create({
      data: {
        channelId,
        kind: 'STATION_ID',
        text: 'Not reviewed yet.',
        facts: {},
        status: 'PENDING_REVIEW',
        renderStatus: 'READY',
        audioKey: `ai-dj/${channelId}/pending.mp3`,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    })
  })

  beforeEach(async () => {
    await prisma.channel.update({ where: { id: channelId }, data: { aiDjOptOut: false } })
    await prisma.aiDjSettings.upsert({
      where: { id: 'global' },
      create: { id: 'global', enabled: true, stationSlugs: [slug] },
      update: { enabled: true, stationSlugs: [slug] },
    })
  })

  afterAll(async () => {
    await prisma.aiDjSegment.deleteMany({ where: { channelId } })
    await prisma.aiDjSettings.deleteMany({ where: { id: 'global' } })
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
    await app.close()
  })

  it('plays the approved intro before its track, labelled AI DJ, and never an unreviewed one', async () => {
    const body = await fetchM3u()
    expect(body).toContain('AI DJ · Track intro')
    expect(body.indexOf('AI DJ · Track intro')).toBeLessThan(body.indexOf('Atmos'))
    expect(body).toContain('intro.mp3')
    expect(body).not.toContain('pending.mp3')
  })

  it('drops every AI segment when the off switch is off', async () => {
    await prisma.aiDjSettings.update({ where: { id: 'global' }, data: { enabled: false } })
    expect(await fetchM3u()).not.toContain('AI DJ')
  })

  it('drops AI segments on stations that were not chosen', async () => {
    await prisma.aiDjSettings.update({
      where: { id: 'global' },
      data: { stationSlugs: ['tahti-radio'] },
    })
    expect(await fetchM3u()).not.toContain('AI DJ')
  })

  it('drops an intro about an artist who opted out after it was written', async () => {
    await prisma.channel.update({ where: { id: channelId }, data: { aiDjOptOut: true } })
    expect(await fetchM3u()).not.toContain('AI DJ')
  })
})
