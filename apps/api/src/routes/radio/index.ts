// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import {
  PublicRadioSlotListSchema,
  RadioFeatureHistorySchema,
  RadioNowPlayingSchema,
  RadioRecentlyPlayedSchema,
  RadioRotationSchema,
  RadioShowDetailSchema,
  RadioShowNowPlayingSchema,
  RadioShowUpcomingSchema,
  RADIO_SLOT_PUBLIC_MAX_RANGE_DAYS,
  RadioSlotBookingListQuerySchema,
  TAHTI_RADIO_SLUG,
  openApiResponse,
  resolveColorScheme,
  soundPlaybackKey,
  type ColorScheme,
  type BroadcastVisibility,
} from '@tahti/shared'
import { getRadioFeatureHistory } from '../../lib/radio-feature.js'
import { resolveGatedPlaybackUrl } from '../../lib/playback-url.js'
import { resolveChannelUrl } from '../../lib/channel-url.js'
import { trackArtistName, userName } from '../../lib/safe-names.js'
import { findNowPlayingRotationIndex } from '../../lib/rotation-now-playing.js'
import { availableUserWhere } from '../../lib/listed-artist.js'
import { privateLiveBroadcastSelect } from '@tahti/db'
import { showOnAirFor } from '../../lib/radio-show-on-air.js'

const RECENTLY_PLAYED_LIMIT = 10
const UPCOMING_LIMIT = 10
const MS_PER_DAY = 24 * 60 * 60 * 1000

// Same staleness window as apps/api/src/routes/channels/get.ts — stale
// poller data (orchestrator down, channel not actually running) is worse
// than none.
const NOW_PLAYING_STALE_MS = 2 * 60 * 1000

function slotColorScheme(
  colorSchemeJson: string | null | undefined,
  avatarPaletteJson: string | null | undefined,
): ColorScheme | null {
  // Prefer profile-pic palette; fall back to the channel's manual brand scheme.
  const fromAvatar = resolveColorScheme(null, avatarPaletteJson ?? null)
  const fromChannel = resolveColorScheme(colorSchemeJson ?? null, null)
  if (avatarPaletteJson) return fromAvatar
  if (colorSchemeJson) return fromChannel
  return null
}

function nextAndLastShow(
  bookings: Array<{ channelId: string; startAt: Date; endAt: Date }>,
  now: Date,
): Map<string, { nextShowAt: string | null; lastShowAt: string | null }> {
  const map = new Map<string, { nextShowAt: string | null; lastShowAt: string | null }>()
  for (const b of bookings) {
    const cur = map.get(b.channelId) ?? { nextShowAt: null, lastShowAt: null }
    if (b.endAt > now) {
      if (!cur.nextShowAt || b.startAt.toISOString() < cur.nextShowAt) {
        cur.nextShowAt = b.startAt.toISOString()
      }
    } else if (!cur.lastShowAt || b.startAt.toISOString() > cur.lastShowAt) {
      cur.lastShowAt = b.startAt.toISOString()
    }
    map.set(b.channelId, cur)
  }
  return map
}

// M16 — public Tahti Radio now-playing endpoint
const radioRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/v1/radio',
    {
      schema: {
        tags: ['radio'],
        description:
          'M16: Tahti Radio now-playing — is a booked artist currently relaying live, ' +
          'derived straight from RadioSlotBooking rather than a separate service',
        response: openApiResponse(RadioNowPlayingSchema, 'RadioNowPlaying'),
      },
    },
    async (_request, reply) => {
      const now = new Date()
      const liveBooking = await fastify.prisma.radioSlotBooking.findFirst({
        where: {
          startAt: { lte: now },
          endAt: { gt: now },
          channel: { user: availableUserWhere },
        },
        select: {
          channel: {
            select: { slug: true, user: { select: { username: true, displayName: true } } },
          },
        },
      })

      if (!liveBooking) return reply.send({ live: false, channel: null })

      return reply.send({
        live: true,
        channel: {
          slug: liveBooking.channel.slug,
          artistName: userName(liveBooking.channel.user),
        },
      })
    },
  )

  fastify.get(
    '/api/v1/radio/history',
    {
      schema: {
        tags: ['radio'],
        description: 'M16: last featured channels on Tahti Radio',
        response: openApiResponse(RadioFeatureHistorySchema, 'RadioFeatureHistory'),
      },
    },
    async (_request, reply) => {
      const history = await getRadioFeatureHistory(fastify.prisma, 10)
      return reply.send(history)
    },
  )

  // "Recently played" — actual track history (services/orchestrator/src/now-playing-sync.ts
  // logs one row per real track change), not the curated rotation's set order
  // (/rotation) or which artists' live streams got relayed (/history).
  fastify.get(
    '/api/v1/radio/recently-played',
    {
      schema: {
        tags: ['radio'],
        description: 'What actually played on Tahti Radio recently, most recent first',
        response: openApiResponse(RadioRecentlyPlayedSchema, 'RadioRecentlyPlayed'),
      },
    },
    async (request, reply) => {
      const channel = await fastify.prisma.channel.findUnique({
        where: { slug: TAHTI_RADIO_SLUG },
        select: { id: true },
      })
      if (!channel) return reply.send([])

      const rows = await fastify.prisma.radioPlayLog.findMany({
        where: { channelId: channel.id },
        orderBy: { playedAt: 'desc' },
        take: RECENTLY_PLAYED_LIMIT,
        select: {
          id: true,
          title: true,
          artistName: true,
          artistUsername: true,
          artworkUrl: true,
          playedAt: true,
          sound: {
            select: {
              id: true,
              isPublic: true,
              status: true,
              mp3Key: true,
              flacKey: true,
              peaks: true,
              accessMode: true,
              purchaseTierId: true,
              channel: {
                select: {
                  userId: true,
                  user: { select: { deletedAt: true, suspendedAt: true } },
                },
              },
            },
          },
        },
      })

      const viewerUserId = request.sessionUser?.id ?? null
      const items = await Promise.all(
        rows.map(async ({ sound, ...row }) => {
          const replayable =
            sound &&
            sound.isPublic &&
            sound.status === 'READY' &&
            !sound.channel.user.deletedAt &&
            !sound.channel.user.suspendedAt
          const { url } = replayable
            ? await resolveGatedPlaybackUrl(fastify.prisma, {
                playbackKey: soundPlaybackKey(sound),
                artistUserId: sound.channel.userId,
                accessMode: sound.accessMode,
                purchaseTierId: sound.purchaseTierId,
                viewerUserId,
              })
            : { url: null }
          return {
            ...row,
            playedAt: row.playedAt.toISOString(),
            soundId: replayable ? sound.id : null,
            audioUrl: url,
            peaks: replayable
              ? Array.isArray(sound.peaks)
                ? (sound.peaks as number[])
                : null
              : null,
          }
        }),
      )

      return reply.send(items)
    },
  )

  // STREAM-011: public "up next" preview — Tahti Radio's own curated rotation
  // order (the same per-channel CuratedRotationItem rows Liquidsoap's
  // fallback.m3u lookup reads, mirrored from Tahti Selects by
  // seed-tahti-radio-rotation.ts but tracked separately per channelId since).
  // The rotation plays in shuffle by default, so this is illustrative ("in the
  // rotation"), not a live-synced guarantee of exact play order.
  fastify.get(
    '/api/v1/radio/rotation',
    {
      schema: {
        tags: ['radio'],
        description: 'Tahti Radio curated rotation, in admin-set order',
        response: openApiResponse(RadioRotationSchema, 'RadioRotation'),
      },
    },
    async (_request, reply) => {
      const channel = await fastify.prisma.channel.findUnique({
        where: { slug: TAHTI_RADIO_SLUG },
        select: { id: true },
      })
      if (!channel) return reply.send([])

      const items = await fastify.prisma.curatedRotationItem.findMany({
        where: { channelId: channel.id, sound: { isPublic: true, status: 'READY' } },
        orderBy: { position: 'asc' },
        take: 20,
        select: {
          id: true,
          sound: {
            select: {
              title: true,
              artistName: true,
              bannerUrl: true,
              channel: { select: { user: { select: { displayName: true, username: true } } } },
            },
          },
        },
      })

      return reply.send(
        items.map((item) => ({
          id: item.id,
          title: item.sound.title,
          artistName: trackArtistName(item.sound),
          artistUsername: item.sound.artistName ? null : item.sound.channel.user.username,
          artworkUrl: item.sound.bannerUrl,
        })),
      )
    },
  )

  // Public calendar of booked live-artist slots on Tahti Radio — no auth, so
  // listeners (not just members) can see who's playing live and when.
  fastify.get(
    '/api/v1/radio/slots',
    {
      schema: {
        tags: ['radio'],
        description: 'Public calendar of booked live-artist slots on Tahti Radio',
        response: openApiResponse(PublicRadioSlotListSchema, 'PublicRadioSlotList'),
      },
    },
    async (request, reply) => {
      const parsed = RadioSlotBookingListQuerySchema.safeParse(request.query)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid query' })
      }
      const from = new Date(parsed.data.from)
      const to = new Date(parsed.data.to)
      if (to <= from) return reply.status(400).send({ error: '"to" must be after "from"' })
      if (to.getTime() - from.getTime() > RADIO_SLOT_PUBLIC_MAX_RANGE_DAYS * MS_PER_DAY) {
        return reply
          .status(400)
          .send({ error: `The range can span at most ${RADIO_SLOT_PUBLIC_MAX_RANGE_DAYS} days` })
      }

      const rows = await fastify.prisma.radioSlotBooking.findMany({
        where: { startAt: { lt: to }, endAt: { gt: from }, channel: { user: availableUserWhere } },
        orderBy: { startAt: 'asc' },
        include: {
          channel: {
            select: {
              id: true,
              slug: true,
              colorSchemeJson: true,
              streamOverlayCoverUrl: true,
              user: {
                select: {
                  displayName: true,
                  username: true,
                  avatarUrl: true,
                  avatarPaletteJson: true,
                },
              },
            },
          },
        },
      })

      const channelIds = [...new Set(rows.map((r) => r.channel.id))]
      const now = new Date()
      const scheduleRows =
        channelIds.length === 0
          ? []
          : await fastify.prisma.radioSlotBooking.findMany({
              where: { channelId: { in: channelIds } },
              select: { channelId: true, startAt: true, endAt: true },
              orderBy: { startAt: 'asc' },
            })
      const scheduleByChannel = nextAndLastShow(scheduleRows, now)

      return reply.send(
        rows.map((r) => {
          const schedule = scheduleByChannel.get(r.channel.id) ?? {
            nextShowAt: null,
            lastShowAt: null,
          }
          return {
            id: r.id,
            startAt: r.startAt.toISOString(),
            endAt: r.endAt.toISOString(),
            note: r.note,
            showType: r.showType,
            coverUrl: r.channel.streamOverlayCoverUrl,
            colorScheme: slotColorScheme(
              r.channel.colorSchemeJson,
              r.channel.user.avatarPaletteJson,
            ),
            nextShowAt: schedule.nextShowAt,
            lastShowAt: schedule.lastShowAt,
            artist: {
              displayName: userName(r.channel.user),
              username: r.channel.user.username,
              avatarUrl: r.channel.user.avatarUrl,
              channelSlug: r.channel.slug,
            },
          }
        }),
      )
    },
  )

  // Radio "show" detail page — there's no separate Show entity, so this is an
  // artist's full Tahti Radio booking history: past episodes (aired) plus
  // whatever's still scheduled. Public/no-auth, same as /slots.
  fastify.get<{ Params: { channelSlug: string } }>(
    '/api/v1/radio/show/:channelSlug',
    {
      schema: {
        tags: ['radio'],
        description: "An artist's Tahti Radio show: past + upcoming booked slots",
        response: openApiResponse(RadioShowDetailSchema, 'RadioShowDetail'),
      },
    },
    async (request, reply) => {
      const channel = await fastify.prisma.channel.findFirst({
        where: { slug: request.params.channelSlug, user: availableUserWhere },
        select: {
          id: true,
          slug: true,
          colorSchemeJson: true,
          streamOverlayCoverUrl: true,
          user: {
            select: {
              displayName: true,
              username: true,
              avatarUrl: true,
              avatarPaletteJson: true,
              bio: true,
            },
          },
        },
      })
      if (!channel) return reply.status(404).send({ error: 'Show not found' })

      const now = new Date()
      const [pastRows, upcomingRows] = await Promise.all([
        fastify.prisma.radioSlotBooking.findMany({
          where: { channelId: channel.id, endAt: { lte: now } },
          orderBy: { startAt: 'desc' },
          take: 50,
          select: {
            id: true,
            startAt: true,
            endAt: true,
            note: true,
            showType: true,
            // Broadcast.soundId is a bare scalar column (no Prisma
            // relation to Sound declared on either model) — resolved
            // via a second batch query below, not a nested select.
            // A slot can have several sessions (e.g. a preview that never
            // went live), so prefer the one that actually aired.
            broadcasts: {
              select: {
                soundId: true,
                title: true,
                description: true,
                artworkUrl: true,
                visibility: true,
              },
              orderBy: { wentLiveAt: { sort: 'desc', nulls: 'last' } },
              take: 1,
            },
          },
        }),
        fastify.prisma.radioSlotBooking.findMany({
          where: { channelId: channel.id, endAt: { gt: now } },
          orderBy: { startAt: 'asc' },
          select: { id: true, startAt: true, endAt: true, note: true, showType: true },
        }),
      ])

      const soundIds = [
        ...new Set(pastRows.flatMap((r) => r.broadcasts.map((b) => b.soundId).filter((id) => id))),
      ] as string[]
      // Only a *published* recording counts as "the artist published it" —
      // an soundd-but-still-private item shouldn't show up as a public
      // recording link on this no-auth page.
      const recordingRows =
        soundIds.length === 0
          ? []
          : await fastify.prisma.sound.findMany({
              where: { id: { in: soundIds }, isPublic: true, status: 'READY' },
              select: { id: true, title: true, channel: { select: { slug: true } } },
            })
      const recordingBySoundId = new Map(recordingRows.map((r) => [r.id, r]))

      const toEpisode = (r: {
        id: string
        startAt: Date
        endAt: Date
        note: string | null
        showType: 'LIVE_SET' | 'TALK'
        broadcasts?: {
          soundId: string | null
          title: string | null
          description: string | null
          artworkUrl: string | null
          visibility: BroadcastVisibility
        }[]
      }) => {
        const broadcast = r.broadcasts?.[0]
        const soundId = broadcast?.soundId
        const recordingItem = soundId ? recordingBySoundId.get(soundId) : null
        // This page is public, so a fan-only session's details stay hidden.
        const publicBroadcast = broadcast?.visibility === 'PUBLIC' ? broadcast : null
        return {
          id: r.id,
          startAt: r.startAt.toISOString(),
          endAt: r.endAt.toISOString(),
          note: r.note,
          showType: r.showType,
          title: publicBroadcast?.title ?? null,
          description: publicBroadcast?.description ?? null,
          coverUrl: publicBroadcast ? (publicBroadcast.artworkUrl ?? channel.user.avatarUrl) : null,
          recording: recordingItem
            ? {
                soundId: recordingItem.id,
                title: recordingItem.title,
                channelItemUrl: resolveChannelUrl(recordingItem.channel.slug, {
                  hash: `sound-item-${recordingItem.id}`,
                }),
              }
            : null,
        }
      }

      return reply.send({
        artist: {
          displayName: userName(channel.user),
          username: channel.user.username,
          avatarUrl: channel.user.avatarUrl,
          channelSlug: channel.slug,
          bio: channel.user.bio,
          coverUrl: channel.streamOverlayCoverUrl,
          colorScheme: slotColorScheme(channel.colorSchemeJson, channel.user.avatarPaletteJson),
        },
        pastEpisodes: pastRows.map(toEpisode),
        upcomingEpisodes: upcomingRows.map(toEpisode),
        nextShowAt: upcomingRows[0]?.startAt.toISOString() ?? null,
        lastShowAt: pastRows[0]?.startAt.toISOString() ?? null,
      })
    },
  )

  // Lightweight, independently-pollable now-playing for a channel's Tahti
  // Radio show page — same Channel.nowPlaying* columns as the main public
  // channel payload (apps/api/src/routes/channels/get.ts), resolved here
  // too so RadioShowView doesn't need to re-fetch the whole show payload
  // (past/upcoming episodes) on every poll.
  fastify.get<{ Params: { channelSlug: string } }>(
    '/api/v1/radio/show/:channelSlug/now-playing',
    {
      schema: {
        tags: ['radio'],
        description: "A channel's current now-playing track, for its Tahti Radio show page",
        response: openApiResponse(RadioShowNowPlayingSchema, 'RadioShowNowPlaying'),
      },
    },
    async (request, reply) => {
      const channel = await fastify.prisma.channel.findUnique({
        where: { slug: request.params.channelSlug },
        select: {
          id: true,
          userId: true,
          nowPlayingTitle: true,
          nowPlayingSoundId: true,
          nowPlayingArtistName: true,
          nowPlayingArtistUsername: true,
          nowPlayingArtworkUrl: true,
          nowPlayingDurationSec: true,
          nowPlayingUpdatedAt: true,
          broadcasts: privateLiveBroadcastSelect,
        },
      })
      if (!channel) return reply.status(404).send({ error: 'Show not found' })
      if (channel.broadcasts.length > 0 && request.sessionUser?.id !== channel.userId) {
        return reply.send({ track: null })
      }

      const fresh =
        channel.nowPlayingUpdatedAt != null &&
        Date.now() - channel.nowPlayingUpdatedAt.getTime() < NOW_PLAYING_STALE_MS
      const track =
        fresh && channel.nowPlayingTitle && channel.nowPlayingArtistName
          ? {
              soundId: channel.nowPlayingSoundId,
              title: channel.nowPlayingTitle,
              artistName: channel.nowPlayingArtistName,
              artistUsername: channel.nowPlayingArtistUsername,
              artworkUrl: channel.nowPlayingArtworkUrl,
              durationSec: channel.nowPlayingDurationSec,
              startedAt: channel.nowPlayingUpdatedAt!.toISOString(),
            }
          : null

      const show =
        track && request.params.channelSlug === TAHTI_RADIO_SLUG && channel.id
          ? await showOnAirFor(fastify.prisma, channel.id, track.soundId)
          : null
      return reply.send(
        request.params.channelSlug === TAHTI_RADIO_SLUG ? { track, show } : { track },
      )
    },
  )

  // Upcoming tracks in a channel's curated rotation queue, starting right
  // after the currently-playing track — same CuratedRotationItem source as
  // /api/v1/radio/rotation (Tahti Radio's own queue) and nowPlayingNext
  // (apps/api/src/routes/channels/get.ts), but the full upcoming list for
  // an arbitrary channel rather than just Tahti Radio or just the one next
  // track. Empty for a channel with no curated rotation configured.
  fastify.get<{ Params: { channelSlug: string } }>(
    '/api/v1/radio/show/:channelSlug/upcoming',
    {
      schema: {
        tags: ['radio'],
        description: "Upcoming tracks in a channel's curated rotation queue",
        response: openApiResponse(RadioShowUpcomingSchema, 'RadioShowUpcoming'),
      },
    },
    async (request, reply) => {
      const channel = await fastify.prisma.channel.findUnique({
        where: { slug: request.params.channelSlug },
        select: { id: true, nowPlayingTitle: true, nowPlayingSoundId: true },
      })
      if (!channel) return reply.status(404).send({ error: 'Show not found' })

      const items = await fastify.prisma.curatedRotationItem.findMany({
        where: { channelId: channel.id, sound: { isPublic: true, status: 'READY' } },
        orderBy: { position: 'asc' },
        select: {
          id: true,
          sound: {
            select: {
              id: true,
              title: true,
              artistName: true,
              bannerUrl: true,
              channel: { select: { user: { select: { displayName: true, username: true } } } },
            },
          },
        },
      })
      if (items.length === 0) return reply.send([])

      const currentIdx = findNowPlayingRotationIndex(items, {
        soundId: channel.nowPlayingSoundId,
        title: channel.nowPlayingTitle,
      })
      const startIdx = currentIdx === -1 ? 0 : (currentIdx + 1) % items.length
      const rotated = [...items.slice(startIdx), ...items.slice(0, startIdx)]
      // A full rotation wraps back around to the current track itself
      // (last in `rotated` once reordered to start right after it) — drop
      // it so a short rotation's "upcoming" queue never re-lists what's
      // already playing.
      const withoutCurrent = currentIdx === -1 ? rotated : rotated.slice(0, -1)
      const ordered = withoutCurrent.slice(0, UPCOMING_LIMIT)

      return reply.send(
        ordered.map((item) => ({
          id: item.id,
          title: item.sound.title,
          artistName: trackArtistName(item.sound),
          artistUsername: item.sound.artistName ? null : item.sound.channel.user.username,
          artworkUrl: item.sound.bannerUrl,
        })),
      )
    },
  )
}

export default radioRoutes
