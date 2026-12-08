// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import { config } from '../../config.js'
import { publicMediaUrl } from '../../lib/public-media-url.js'
import { resolveArtistUrl } from '../../lib/artist-url.js'
import { cleanupUsersByEmailPrefix, createTestArtist } from '../../test/helpers.js'
import {
  buildChannelSoundRssXml,
  buildRss,
  collectionRssItems,
  escXml,
  loadChannelSoundRssSource,
  rssEnclosureUrl,
  type CollectionItemRow,
} from './rss.js'

const PREFIX = 'collections-rss-'

const sound = (overrides: Partial<NonNullable<CollectionItemRow['sound']>> = {}) => ({
  id: 'snd-1',
  title: 'Sunset Mix',
  description: null,
  durationSec: 125,
  mp3Key: 'mp3/sunset.mp3',
  flacKey: null,
  accessMode: 'FREE' as const,
  createdAt: new Date('2026-03-04T05:06:07Z'),
  ...overrides,
})

describe('escXml', () => {
  it('escapes the characters that break XML', () => {
    expect(escXml(`Tom & "Jerry" <3 > 2`)).toBe('Tom &amp; &quot;Jerry&quot; &lt;3 &gt; 2')
    expect(escXml('plain')).toBe('plain')
    expect(escXml('&lt;')).toBe('&amp;lt;')
  })
})

describe('rssEnclosureUrl', () => {
  it('points free tracks at the public media url, preferring the flac key', () => {
    expect(rssEnclosureUrl({ mp3Key: 'mp3/a.mp3', flacKey: null })).toBe(
      publicMediaUrl('mp3/a.mp3'),
    )
    expect(
      rssEnclosureUrl({ mp3Key: 'mp3/a.mp3', flacKey: 'flac/a.flac', accessMode: 'FREE' }),
    ).toBe(publicMediaUrl('flac/a.flac'))
  })

  it('never publishes a stable url for gated tracks or tracks without audio', () => {
    expect(
      rssEnclosureUrl({ mp3Key: 'mp3/a.mp3', flacKey: null, accessMode: 'PURCHASE' }),
    ).toBeNull()
    expect(
      rssEnclosureUrl({ mp3Key: 'mp3/a.mp3', flacKey: null, accessMode: 'SUBSCRIBERS_ONLY' }),
    ).toBeNull()
    expect(rssEnclosureUrl({ mp3Key: null, flacKey: null })).toBeNull()
  })
})

describe('buildRss', () => {
  const item = {
    title: 'A & B',
    description: '<b>bold</b>',
    pubDate: new Date('2026-03-04T05:06:07Z'),
    duration: 125,
    enclosureUrl: 'https://cdn.example/a.mp3?x=1&y=2',
    guid: 'https://tahti.live/c/x#1',
  }

  it('wraps escaped channel fields and items in an iTunes-compatible feed', () => {
    const xml = buildRss({
      title: 'My "Feed"',
      description: 'About <me>',
      link: 'https://tahti.live/u/me',
      items: [item],
    })
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true)
    expect(xml).toContain('xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"')
    expect(xml).toContain('<title>My &quot;Feed&quot;</title>')
    expect(xml).toContain('<description>About &lt;me&gt;</description>')
    expect(xml).toContain('<link>https://tahti.live/u/me</link>')
    expect(xml).toContain('<language>fi</language>')
    expect(xml).toContain('<title>A &amp; B</title>')
    expect(xml).toContain('<description>&lt;b&gt;bold&lt;/b&gt;</description>')
    expect(xml).toContain('<pubDate>Wed, 04 Mar 2026 05:06:07 GMT</pubDate>')
    expect(xml).toContain('<guid isPermaLink="true">https://tahti.live/c/x#1</guid>')
    expect(xml).toContain('<itunes:duration>2:05</itunes:duration>')
    expect(xml).toContain(
      '<enclosure url="https://cdn.example/a.mp3?x=1&amp;y=2" type="audio/mpeg" length="0"/>',
    )
  })

  it('pads seconds, omits the enclosure when there is no url and handles no items', () => {
    const xml = buildRss({
      title: 't',
      description: 'd',
      link: 'l',
      items: [{ ...item, duration: 3601, enclosureUrl: null }],
    })
    expect(xml).toContain('<itunes:duration>60:01</itunes:duration>')
    expect(xml).not.toContain('<enclosure')

    const empty = buildRss({ title: 't', description: 'd', link: 'l', items: [] })
    expect(empty).not.toContain('<item>')
    expect(empty).toContain('</channel>')
  })
})

describe('collectionRssItems', () => {
  it('maps sounds and releases, skipping rows with neither', () => {
    const rows: CollectionItemRow[] = [
      { sound: sound({ description: 'Chill' }), release: null },
      {
        sound: null,
        release: {
          title: 'Debut EP',
          description: null,
          smartLinkSlug: 'debut-ep',
          releaseDate: new Date('2026-01-02T00:00:00Z'),
        },
      },
      { sound: null, release: null },
    ]
    const items = collectionRssItems(rows, 'someone')
    expect(items).toHaveLength(2)
    expect(items[0]).toEqual({
      title: 'Sunset Mix',
      description: 'Chill',
      pubDate: new Date('2026-03-04T05:06:07Z'),
      duration: 125,
      enclosureUrl: publicMediaUrl('mp3/sunset.mp3'),
      guid: `${config.appUrl}/u/someone/c/item/snd-1`,
    })
    expect(items[1]).toEqual({
      title: 'Debut EP',
      description: '',
      pubDate: new Date('2026-01-02T00:00:00Z'),
      duration: 0,
      enclosureUrl: null,
      guid: `${config.appUrl}/r/debut-ep`,
    })
  })

  it('treats a missing duration as zero and hides gated audio', () => {
    const [free, gated] = collectionRssItems(
      [
        { sound: sound({ durationSec: null }), release: null },
        { sound: sound({ id: 'snd-2', accessMode: 'PURCHASE' }), release: null },
      ],
      'someone',
    )
    expect(free.duration).toBe(0)
    expect(gated.enclosureUrl).toBeNull()
  })
})

describe('channel sound feeds', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let username: string
  let slug: string
  let channelId: string
  let userId: string

  const makeSound = (
    title: string,
    data: Record<string, unknown> = {},
    createdAt = new Date('2026-04-01T00:00:00Z'),
  ) =>
    prisma.sound.create({
      data: {
        channelId,
        title: `${PREFIX}${title}`,
        status: 'READY',
        isPublic: true,
        mp3Key: `mp3/${PREFIX}${title}.mp3`,
        createdAt,
        ...data,
      },
    })

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: `${PREFIX}artist`,
      displayName: 'Feed & Friends',
    })
    username = artist.username
    slug = artist.channel!.slug
    channelId = artist.channel!.id
    userId = artist.id
    await prisma.user.update({ where: { id: userId }, data: { bio: 'Beats <and> bytes' } })
    await makeSound('old', { durationSec: 61 }, new Date('2026-04-01T00:00:00Z'))
    await makeSound('new', { description: 'Fresh & loud' }, new Date('2026-05-01T00:00:00Z'))
    await makeSound('private', { isPublic: false })
    await makeSound('processing', { status: 'PROCESSING' })
    await makeSound('gated', { accessMode: 'SUBSCRIBERS_ONLY' }, new Date('2026-06-01T00:00:00Z'))
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('loads only public ready sounds, newest first, with the artist profile', async () => {
    const source = await loadChannelSoundRssSource({ prisma }, slug)
    expect(source).not.toBeNull()
    expect(source!.user).toMatchObject({ username, displayName: 'Feed & Friends' })
    expect(source!.sounds.map((s) => s.title)).toEqual([
      `${PREFIX}gated`,
      `${PREFIX}new`,
      `${PREFIX}old`,
    ])
    expect(await loadChannelSoundRssSource({ prisma }, 'no-such-channel')).toBeNull()
  })

  it('builds channel xml with escaped names, durations and gated tracks without enclosures', async () => {
    const source = (await loadChannelSoundRssSource({ prisma }, slug))!
    const xml = buildChannelSoundRssXml(source)
    expect(xml).toContain('<title>Feed &amp; Friends — Tahti</title>')
    expect(xml).toContain('<description>Beats &lt;and&gt; bytes</description>')
    expect(xml).toContain(`<link>${resolveArtistUrl(username)}</link>`)
    expect(xml).toContain('Fresh &amp; loud')
    expect(xml).toContain('<itunes:duration>1:01</itunes:duration>')
    expect(xml).toContain(`${config.appUrl}/c/${slug}#`)
    expect(xml).toContain(publicMediaUrl(`mp3/${PREFIX}new.mp3`)!)
    expect(xml).not.toContain(`mp3/${PREFIX}gated.mp3`)
    expect(xml).not.toContain(`${PREFIX}private`)
    expect(xml).not.toContain(`${PREFIX}processing`)
  })

  it('falls back to a generated description when the artist has no bio', async () => {
    await prisma.user.update({ where: { id: userId }, data: { bio: null } })
    const xml = buildChannelSoundRssXml((await loadChannelSoundRssSource({ prisma }, slug))!)
    expect(xml).toContain('<description>Feed &amp; Friends on Tahti</description>')
  })

  it('serves the feed by channel slug and by artist username without a session', async () => {
    const bySlug = await app.inject({ method: 'GET', url: `/api/v1/c/${slug}/rss.xml` })
    expect(bySlug.statusCode).toBe(200)
    expect(bySlug.headers['content-type']).toContain('application/rss+xml')
    expect(bySlug.body).toContain(`${PREFIX}new`)

    const byUser = await app.inject({ method: 'GET', url: `/api/v1/u/${username}/rss.xml` })
    expect(byUser.statusCode).toBe(200)
    expect(byUser.body).toBe(bySlug.body)
  })

  it('answers 404 for an unknown channel or artist', async () => {
    const channel = await app.inject({ method: 'GET', url: '/api/v1/c/no-such-channel/rss.xml' })
    expect(channel.statusCode).toBe(404)
    expect(channel.json().error).toBe('Channel not found')
    const artist = await app.inject({ method: 'GET', url: '/api/v1/u/no-such-artist/rss.xml' })
    expect(artist.statusCode).toBe(404)
    expect(artist.json().error).toBe('Artist not found')
  })
})
