// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

// Volume for the screenshots scenario so list and grid screens render
// populated instead of empty states: more releases, a show series with
// episodes, listener accounts with follows/likes/comments/listen stats, and
// published grants. Everything hangs off seed users, so deleting those users
// (screenshots.ts does, by email) removes it again; ListenSession has no FK to
// a channel and is cleared by fingerprint prefix instead.

import { prisma, Prisma } from '@tahti/db'
import { buildSeedChannelData, type SeedAccount } from './shared.js'

const DAY_MS = 24 * 60 * 60 * 1000
const LISTEN_FINGERPRINT_PREFIX = 'screenshot-ls-'

export const LISTENERS: SeedAccount[] = [
  ['aino', 'Aino Virtanen'],
  ['eero', 'Eero Laine'],
  ['helmi', 'Helmi Nieminen'],
  ['ilmari', 'Ilmari Koskinen'],
  ['kerttu', 'Kerttu Heikkinen'],
  ['lauri', 'Lauri Järvinen'],
  ['minja', 'Minja Lehtonen'],
  ['onni', 'Onni Salonen'],
  ['saga', 'Saga Lindqvist'],
  ['tuomas', 'Tuomas Rantanen'],
  ['venla', 'Venla Mattila'],
  ['jonas', 'Jonas Berg'],
].map(([handle, displayName]) => ({
  email: `screenshot-listener-${handle}@e2e.tahti.live`,
  username: `screenshot-listener-${handle}`,
  displayName,
}))

export const EXTRA_ARTISTS: (SeedAccount & { bio: string; genre: string; countryCode: string })[] =
  [
    {
      username: 'screenshot-kaamos',
      displayName: 'Kaamos Collective',
      bio: 'Dub techno trio recording long-form sessions in Oulu.',
      genre: 'Dub Techno',
      countryCode: 'FI',
    },
    {
      username: 'screenshot-saaristo',
      displayName: 'Saaristo',
      bio: 'Field recordings and modular ambient from the Turku archipelago.',
      genre: 'Ambient',
      countryCode: 'FI',
    },
    {
      username: 'screenshot-nordvind',
      displayName: 'Nordvind',
      bio: 'Melodic house from Gothenburg, weekly sets on Tahti Radio.',
      genre: 'Melodic House',
      countryCode: 'SE',
    },
    {
      username: 'screenshot-routa',
      displayName: 'Routa',
      bio: 'Breakbeat and electro, live hardware only.',
      genre: 'Electro',
      countryCode: 'FI',
    },
  ].map((a) => ({ ...a, email: `${a.username}@e2e.tahti.live` }))

export const EXTRA_EMAILS = [...LISTENERS, ...EXTRA_ARTISTS].map((a) => a.email)

export const SHOW_SERIES_NAME = 'Northern Frequencies'

interface CoreFixtures {
  passwordHash: string
  now: Date
  artist: { id: string; channelId: string; displayName: string }
  liveArtist: { id: string; channelId: string; displayName: string }
  member: { id: string }
  free: { id: string }
  board: { id: string }
  archiveSoundId: string
}

function scheme(bg: string, accent: string, text: string, muted: string, highlight: string) {
  return JSON.stringify({ bg, accent, text, muted, highlight })
}

const SCHEMES = [
  scheme('#0f172a', '#38bdf8', '#e0f2fe', '#475569', '#7dd3fc'),
  scheme('#1f0a12', '#f43f5e', '#ffe4e6', '#7f5560', '#fb7185'),
  scheme('#0b1f14', '#22c55e', '#dcfce7', '#4b6b57', '#4ade80'),
  scheme('#1a1405', '#eab308', '#fef9c3', '#78716c', '#facc15'),
  scheme('#140b24', '#8b5cf6', '#ede9fe', '#5b4b7a', '#a78bfa'),
]

const PRESETS = ['AURORA', 'PARTICLE_FIELD', 'REACTIVE_GRID', 'MINIMAL'] as const

/** Deterministic 0..255 waveform so track rows draw a real-looking peak bar. */
function fakePeaks(seed: number, buckets = 200): number[] {
  return Array.from({ length: buckets }, (_, i) => {
    const wave = Math.sin((i + seed) / 7) * 0.35 + Math.sin((i * (seed + 3)) / 23) * 0.25
    return Math.max(12, Math.min(255, Math.round((0.5 + wave) * 255)))
  })
}

function daysAgo(now: Date, days: number, hours = 0): Date {
  return new Date(now.getTime() - days * DAY_MS - hours * 60 * 60 * 1000)
}

async function createRelease(
  userId: string,
  index: number,
  spec: {
    title: string
    type: 'SINGLE' | 'EP' | 'ALBUM' | 'COMPILATION' | 'REMIX'
    slug: string
    releaseDate: Date
    genre: string
    tracks: string[]
  },
) {
  return prisma.release.create({
    data: {
      userId,
      title: spec.title,
      type: spec.type,
      releaseDate: spec.releaseDate,
      genre: spec.genre,
      description: `${spec.title} — seeded for e2e screenshots.`,
      smartLinkSlug: spec.slug,
      state: 'PUBLISHED',
      publishedAt: spec.releaseDate,
      visualPreset: PRESETS[index % PRESETS.length],
      colorSchemeJson: SCHEMES[index % SCHEMES.length],
      tracks: {
        create: spec.tracks.map((title, i) => ({
          position: i + 1,
          title,
          durationSec: 180 + ((index * 37 + i * 53) % 240),
          genre: spec.genre,
          status: 'READY' as const,
          peaks: fakePeaks(index * 10 + i),
        })),
      },
    },
  })
}

async function createSound(
  channelId: string,
  index: number,
  spec: {
    title: string
    genre: string
    contentType: 'DJ_SET' | 'SHOW' | 'EPISODE' | 'LIVE' | 'TRACK'
    releasedAt: Date
    durationSec: number
  },
) {
  return prisma.sound.create({
    data: {
      channelId,
      title: spec.title,
      genre: spec.genre,
      contentType: spec.contentType,
      description: `${spec.title} — seeded for e2e screenshots.`,
      durationSec: spec.durationSec,
      releasedAt: spec.releasedAt,
      createdAt: spec.releasedAt,
      status: 'READY',
      isPublic: true,
      visualPreset: PRESETS[index % PRESETS.length],
      colorSchemeJson: SCHEMES[index % SCHEMES.length],
      peaks: fakePeaks(100 + index),
    },
  })
}

export async function clearScreenshotExtras(): Promise<void> {
  await prisma.listenSession.deleteMany({
    where: { byFingerprint: { startsWith: LISTEN_FINGERPRINT_PREFIX } },
  })
}

export async function seedScreenshotExtras(core: CoreFixtures) {
  const { now, passwordHash, artist, liveArtist } = core

  const listeners: { id: string; username: string }[] = []
  for (const [i, account] of LISTENERS.entries()) {
    const isMember = i % 3 === 0
    listeners.push(
      await prisma.user.create({
        data: {
          email: account.email,
          passwordHash,
          username: account.username,
          displayName: account.displayName,
          emailVerifiedAt: daysAgo(now, 60 - i * 3),
          createdAt: daysAgo(now, 60 - i * 3),
          tier: 'FREE',
          countryCode: ['FI', 'SE', 'DE', 'NO', 'EE'][i % 5],
          isMember,
          ...(isMember
            ? {
                memberNumber: 99010 + i,
                memberSince: daysAgo(now, 45 - i),
                membership: {
                  create: { status: 'ACTIVE' as const, activatedAt: daysAgo(now, 45 - i) },
                },
              }
            : {}),
        },
      }),
    )
  }

  const extraArtists: {
    id: string
    username: string
    displayName: string | null
    channelId: string
    genre: string
  }[] = []
  for (const [i, account] of EXTRA_ARTISTS.entries()) {
    const created = await prisma.user.create({
      data: {
        email: account.email,
        passwordHash,
        username: account.username,
        displayName: account.displayName,
        bio: account.bio,
        countryCode: account.countryCode,
        emailVerifiedAt: daysAgo(now, 200),
        tier: 'ARTIST',
        isMember: true,
        memberNumber: 99030 + i,
        memberSince: daysAgo(now, 200 - i * 10),
        membership: { create: { status: 'ACTIVE', activatedAt: daysAgo(now, 200 - i * 10) } },
        channel: {
          create: {
            ...(await buildSeedChannelData(account.username, {
              liveSourcePass: 'screenshot-pass',
              rtmpStreamKey: `${account.username}__screenshot`,
            })),
            visualPreset: PRESETS[i % PRESETS.length],
            colorSchemeJson: SCHEMES[(i + 2) % SCHEMES.length],
          },
        },
      },
      include: { channel: true },
    })
    extraArtists.push({ ...created, channelId: created.channel!.id, genre: account.genre })
  }

  const demoReleases = [
    {
      title: 'Kaamos Sessions',
      type: 'ALBUM',
      genre: 'Ambient',
      tracks: ['Blue Hour', 'Snowlight', 'Long Night', 'Ice Road', 'First Sun', 'Thaw'],
    },
    {
      title: 'Harbour Lights',
      type: 'EP',
      genre: 'Deep House',
      tracks: ['Pier 4', 'Low Tide', 'Fog Signal'],
    },
    { title: 'Tunturi', type: 'SINGLE', genre: 'Deep House', tracks: ['Tunturi'] },
    {
      title: 'Aurora (Remixes)',
      type: 'REMIX',
      genre: 'Techno',
      tracks: ['Aurora (Routa Remix)', 'Aurora (Nordvind Dub)'],
    },
    {
      title: 'Helsinki Night Drive',
      type: 'SINGLE',
      genre: 'Electronica',
      tracks: ['Night Drive'],
    },
    {
      title: 'Member Sounds Vol. 1',
      type: 'COMPILATION',
      genre: 'Electronic',
      tracks: ['Opening', 'Undertow', 'Glass Coast', 'Closing'],
    },
  ] as const
  let releaseCount = 0
  for (const [i, r] of demoReleases.entries()) {
    await createRelease(artist.id, i, {
      ...r,
      tracks: [...r.tracks],
      slug: `screenshot-${r.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/-$/, '')}`,
      releaseDate: daysAgo(now, 20 + i * 41),
    })
    releaseCount++
  }
  const liveReleases = [
    {
      title: 'Loop Station Live',
      type: 'ALBUM',
      genre: 'Techno',
      tracks: ['Take One', 'Take Two', 'Take Three', 'Encore'],
    },
    { title: 'Tampere 303', type: 'SINGLE', genre: 'Acid', tracks: ['Tampere 303'] },
  ] as const
  for (const [i, r] of liveReleases.entries()) {
    await createRelease(liveArtist.id, i + 10, {
      ...r,
      tracks: [...r.tracks],
      slug: `screenshot-live-${r.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      releaseDate: daysAgo(now, 15 + i * 60),
    })
    releaseCount++
  }
  for (const [i, a] of extraArtists.entries()) {
    await createRelease(a.id, i + 20, {
      title: `${a.displayName} EP`,
      type: 'EP',
      genre: a.genre,
      slug: `${a.username}-ep`,
      releaseDate: daysAgo(now, 30 + i * 25),
      tracks: ['Part I', 'Part II', 'Part III'],
    })
    releaseCount++
  }

  const episodeTitles = [
    'Northern Frequencies 001 — Polar Night',
    'Northern Frequencies 002 — Snow Dub',
    'Northern Frequencies 003 — Guest: Saaristo',
    'Northern Frequencies 004 — Archive Digging',
    'Northern Frequencies 005 — Guest: Kaamos Collective',
    'Northern Frequencies 006 — Spring Equinox',
  ]
  const episodeSounds = []
  for (const [i, title] of episodeTitles.entries()) {
    episodeSounds.push(
      await createSound(artist.channelId, i, {
        title,
        genre: 'Deep House',
        contentType: 'EPISODE',
        releasedAt: daysAgo(now, (episodeTitles.length - i) * 7),
        durationSec: 3600 + i * 120,
      }),
    )
  }
  const mixSounds = []
  const mixes = [
    { title: 'Sunrise set at Flow', contentType: 'DJ_SET', genre: 'Melodic House' },
    { title: 'Studio jam #12', contentType: 'LIVE', genre: 'Ambient' },
    { title: 'Midwinter ambient mix', contentType: 'DJ_SET', genre: 'Ambient' },
    { title: 'Polar Drift (Extended)', contentType: 'TRACK', genre: 'Deep House' },
  ] as const
  for (const [i, m] of mixes.entries()) {
    mixSounds.push(
      await createSound(artist.channelId, i + 6, {
        ...m,
        releasedAt: daysAgo(now, 3 + i * 9),
        durationSec: m.contentType === 'TRACK' ? 412 : 5400,
      }),
    )
  }
  for (const [i, a] of extraArtists.entries()) {
    mixSounds.push(
      await createSound(a.channelId, i + 10, {
        title: `${a.displayName} — live session`,
        genre: a.genre,
        contentType: 'LIVE',
        releasedAt: daysAgo(now, 5 + i * 4),
        durationSec: 2700,
      }),
    )
  }

  const series = await prisma.liveShowSeries.create({
    data: {
      channelId: artist.channelId,
      name: SHOW_SERIES_NAME,
      tagline: 'Weekly deep house and ambient from Helsinki',
      description: 'A weekly two-hour show with guests from the Tahti co-op.',
      mode: 'SERIES',
      scheduleNote: 'Thursdays 20:00 UTC',
      recurrenceEnabled: true,
      recurrenceDays: [4],
      recurrenceTimeOfDay: '20:00',
      recurrenceDurationMin: 120,
      recurrenceTimezone: 'UTC',
      nextEpisodeNumber: episodeSounds.length + 1,
    },
  })
  await prisma.liveShowEpisode.createMany({
    data: episodeSounds.map((sound, i) => ({
      channelId: artist.channelId,
      seriesId: series.id,
      episodeNumber: i + 1,
      title: sound.title,
      description: `Episode ${i + 1} of ${SHOW_SERIES_NAME}.`,
      status: 'APPROVED' as const,
      soundId: sound.id,
      createdAt: sound.releasedAt,
    })),
  })

  const allListeners = [...listeners, core.member, core.free]
  const demoSoundIds = [
    core.archiveSoundId,
    ...episodeSounds.map((s) => s.id),
    ...mixSounds.slice(0, 4).map((s) => s.id),
  ]

  await prisma.artistFollow.createMany({
    data: [
      ...allListeners.map((l, i) => ({
        followerUserId: l.id,
        artistUserId: artist.id,
        createdAt: daysAgo(now, i * 2),
      })),
      ...listeners.slice(0, 7).map((l, i) => ({
        followerUserId: l.id,
        artistUserId: liveArtist.id,
        createdAt: daysAgo(now, i * 3),
      })),
      ...extraArtists.flatMap((a, ai) =>
        listeners.slice(ai, ai + 5).map((l) => ({ followerUserId: l.id, artistUserId: a.id })),
      ),
      ...extraArtists.map((a) => ({ followerUserId: core.member.id, artistUserId: a.id })),
      { followerUserId: core.member.id, artistUserId: liveArtist.id },
    ],
    skipDuplicates: true,
  })

  await prisma.soundLike.createMany({
    data: allListeners.flatMap((l, li) =>
      demoSoundIds
        .filter((_, si) => (li + si) % 3 !== 0)
        .map((soundId, si) => ({ userId: l.id, soundId, createdAt: daysAgo(now, (li + si) % 20) })),
    ),
    skipDuplicates: true,
  })

  const commentBodies = [
    'That transition at the half-hour mark!',
    'Played this on repeat all week.',
    'Kiitos! Perfect for the night shift.',
    'Any chance of a tracklist?',
    'The bassline on this one is unreal.',
    'Saw this live at Klubi — even better recorded.',
  ]
  await prisma.comment.createMany({
    data: commentBodies.map((body, i) => ({
      body,
      authorId: allListeners[i % allListeners.length].id,
      soundId: demoSoundIds[i % 3],
      createdAt: daysAgo(now, i, i * 2),
    })),
  })

  const sources = [
    'CHANNEL_PAGE',
    'TAHTI_RADIO',
    'ARTIST_PROFILE',
    'DISCOVER',
    'LIBRARY',
    'EMBED',
  ] as const
  const countries = ['FI', 'SE', 'DE', 'NO', 'EE', 'NL', 'GB']
  const devices = [
    ['Chrome', 'macOS', 'desktop'],
    ['Safari', 'iOS', 'mobile'],
    ['Firefox', 'Windows', 'desktop'],
    ['Chrome', 'Android', 'mobile'],
  ] as const
  const sessions: Prisma.ListenSessionCreateManyInput[] = Array.from({ length: 90 }, (_, i) => {
    const startedAt = daysAgo(now, (i * 29) % 28, i % 24)
    const durationSec = 120 + ((i * 97) % 2400)
    const [uaBrowser, uaOs, uaDeviceType] = devices[i % devices.length]
    return {
      channelId: i % 5 === 4 ? liveArtist.channelId : artist.channelId,
      soundId: i % 5 === 4 ? null : demoSoundIds[i % demoSoundIds.length],
      byUserId: i % 3 === 0 ? allListeners[i % allListeners.length].id : null,
      byFingerprint: `${LISTEN_FINGERPRINT_PREFIX}${i % 40}`,
      byIpHash: `screenshot-ls-ip-${i % 40}`,
      countryCode: countries[i % countries.length],
      city: ['Helsinki', 'Stockholm', 'Berlin', 'Oslo', 'Tallinn', 'Amsterdam', 'London'][i % 7],
      source: sources[i % sources.length],
      startedAt,
      lastSeenAt: new Date(startedAt.getTime() + durationSec * 1000),
      endedAt: new Date(startedAt.getTime() + durationSec * 1000),
      durationSec,
      maxPositionSec: durationSec,
      uaBrowser,
      uaOs,
      uaDeviceType,
      referrerHost: i % 4 === 0 ? 'instagram.com' : null,
    }
  })
  await prisma.listenSession.createMany({ data: sessions })

  await prisma.listenEvent.createMany({
    data: demoSoundIds.flatMap((soundId, si) =>
      Array.from({ length: 6 + ((si * 5) % 14) }, (_, k) => {
        const playedAt = daysAgo(now, k % 28, si % 24)
        return {
          soundId,
          dedupeKey: `screenshot-le-${k}`,
          dayBucket: playedAt.toISOString().slice(0, 10),
          playedAt,
        }
      }),
    ),
    skipDuplicates: true,
  })

  const grantYear = now.getFullYear() - 1
  const grantees = [
    { user: artist, units: 1840, state: 'PAID' as const },
    { user: liveArtist, units: 1320, state: 'PAID' as const },
    ...extraArtists.map((a, i) => ({
      user: { id: a.id, displayName: a.displayName! },
      units: 900 - i * 170,
      state: (['PAID', 'CONFIRMED', 'PENDING', 'UNCLAIMED'] as const)[i],
    })),
  ]
  const totalUnits = grantees.reduce((s, g) => s + g.units, 0)
  const poolCents = 35000
  const shares = grantees.map((g) => Math.floor((g.units / totalUnits) * poolCents))
  // Hand the rounding remainder to the top grantee so the published total
  // matches the pool in the GRANT_RUN audit row.
  shares[0] += poolCents - shares.reduce((s, c) => s + c, 0)
  await prisma.grantDisbursement.createMany({
    data: [
      ...grantees.map((g, i) => ({
        userId: g.user.id,
        forYear: grantYear,
        units: g.units,
        amountCents: BigInt(shares[i]),
        state: g.state,
        publishedAs: g.user.displayName,
        notifiedAt: new Date(Date.UTC(grantYear + 1, 0, 20)),
        confirmedAt:
          g.state === 'PAID' || g.state === 'CONFIRMED'
            ? new Date(Date.UTC(grantYear + 1, 0, 25))
            : null,
        paidAt: g.state === 'PAID' ? new Date(Date.UTC(grantYear + 1, 1, 5)) : null,
        payoutMethod: g.state === 'PAID' ? 'SEPA' : null,
        createdAt: new Date(Date.UTC(grantYear + 1, 0, 15)),
      })),
      ...grantees.slice(0, 3).map((g, i) => ({
        userId: g.user.id,
        forYear: grantYear - 1,
        units: 700 - i * 150,
        amountCents: BigInt(9000 - i * 2500),
        state: 'PAID' as const,
        publishedAs: g.user.displayName,
        notifiedAt: new Date(Date.UTC(grantYear, 0, 20)),
        confirmedAt: new Date(Date.UTC(grantYear, 0, 25)),
        paidAt: new Date(Date.UTC(grantYear, 1, 5)),
        payoutMethod: 'SEPA',
        createdAt: new Date(Date.UTC(grantYear, 0, 15)),
      })),
    ],
  })

  return {
    grantYear,
    grantCount: grantees.length,
    poolCents,
    listeners: listeners.map((l) => l.username),
    extraArtists: extraArtists.map((a) => a.username),
    showSeries: SHOW_SERIES_NAME,
    counts: {
      releases: releaseCount,
      episodes: episodeSounds.length,
      sounds: episodeSounds.length + mixSounds.length,
      listenSessions: sessions.length,
      comments: commentBodies.length,
    },
  }
}
