// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { soundPlaybackKey, type RepostFeedItem } from '@tahti/shared'
import { resolveChannelUrl } from './channel-url.js'
import { availableUserWhere } from './listed-artist.js'
import { resolveGatedPlaybackUrl } from './playback-url.js'
import { userName } from './safe-names.js'

const personSelect = { id: true, username: true, displayName: true, avatarUrl: true } as const

function person(user: { username: string; displayName: string; avatarUrl: string | null }) {
  return { username: user.username, displayName: userName(user), avatarUrl: user.avatarUrl }
}

async function blockedAround(prisma: PrismaClient, viewerUserId: string | null) {
  if (!viewerUserId) return new Set<string>()
  const blocks = await prisma.userBlock.findMany({
    where: { OR: [{ blockerUserId: viewerUserId }, { blockedUserId: viewerUserId }] },
    select: { blockerUserId: true, blockedUserId: true },
  })
  return new Set(
    blocks.map((b) => (b.blockerUserId === viewerUserId ? b.blockedUserId : b.blockerUserId)),
  )
}

/**
 * Tracks and sets reposted, newest first, as feed items: by the given people
 * (a member's feed) or by anyone (Discover, one item per track). Only public,
 * ready sounds by available accounts; anyone the viewer blocked, or who
 * blocked them, drops out on either side of the repost.
 */
export async function repostFeedItems(
  prisma: PrismaClient,
  options: {
    reposterIds: string[] | null
    viewerUserId: string | null
    limit: number
    skipSoundIds?: ReadonlySet<string>
  },
): Promise<RepostFeedItem[]> {
  const { reposterIds, viewerUserId, limit, skipSoundIds } = options
  if (reposterIds && reposterIds.length === 0) return []
  const [blocked, rows] = await Promise.all([
    blockedAround(prisma, viewerUserId),
    prisma.soundRepost.findMany({
      where: {
        ...(reposterIds ? { userId: { in: reposterIds } } : {}),
        user: availableUserWhere,
        sound: {
          isPublic: true,
          status: 'READY',
          channel: { user: availableUserWhere },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: limit * 4,
      select: {
        createdAt: true,
        user: { select: personSelect },
        sound: {
          select: {
            id: true,
            title: true,
            contentType: true,
            bannerUrl: true,
            peaks: true,
            mp3Key: true,
            flacKey: true,
            accessMode: true,
            purchaseTierId: true,
            channel: {
              select: { slug: true, userId: true, user: { select: personSelect } },
            },
          },
        },
      },
    }),
  ])

  const seen = new Set<string>()
  const kept = rows.filter((row) => {
    if (blocked.has(row.user.id) || blocked.has(row.sound.channel.userId)) return false
    if (row.user.id === row.sound.channel.userId) return false
    if (viewerUserId && row.user.id === viewerUserId) return false
    if (skipSoundIds?.has(row.sound.id)) return false
    const key = reposterIds ? `${row.user.id}:${row.sound.id}` : row.sound.id
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  const page = kept.slice(0, limit)
  if (page.length === 0) return []

  const soundIds = [...new Set(page.map((row) => row.sound.id))]
  const [myLikes, likeCounts] = await Promise.all([
    viewerUserId
      ? prisma.soundLike.findMany({
          where: { userId: viewerUserId, soundId: { in: soundIds } },
          select: { soundId: true },
        })
      : Promise.resolve([]),
    prisma.soundLike.groupBy({
      by: ['soundId'],
      where: { soundId: { in: soundIds } },
      _count: true,
    }),
  ])
  const liked = new Set(myLikes.map((like) => like.soundId))
  const likeCount = new Map(likeCounts.map((row) => [row.soundId, row._count]))

  return Promise.all(
    page.map(async ({ createdAt, user, sound }): Promise<RepostFeedItem> => {
      const { url, gate } = await resolveGatedPlaybackUrl(prisma, {
        playbackKey: soundPlaybackKey(sound),
        artistUserId: sound.channel.userId,
        accessMode: sound.accessMode,
        purchaseTierId: sound.purchaseTierId,
        viewerUserId,
      })
      return {
        kind: 'repost',
        id: `${user.id}:${sound.id}`,
        soundId: sound.id,
        date: createdAt.toISOString(),
        artist: person(user),
        title: sound.title,
        contentType: sound.contentType,
        bannerUrl: sound.bannerUrl,
        audioUrl: url,
        peaks: Array.isArray(sound.peaks) ? (sound.peaks as number[]) : null,
        gate,
        channelSlug: sound.channel.slug,
        trackArtist: person(sound.channel.user),
        liked: liked.has(sound.id),
        likeCount: likeCount.get(sound.id) ?? 0,
        url: resolveChannelUrl(sound.channel.slug, { hash: `sound-item-${sound.id}` }),
      }
    }),
  )
}
