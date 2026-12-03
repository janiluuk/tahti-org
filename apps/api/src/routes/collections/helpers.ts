// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyInstance } from 'fastify'
import type { Prisma, PrismaClient } from '@tahti/db'
import { safeDisplayName, soundPlaybackKey } from '@tahti/shared'
import { availableUserWhere, listedArtistSoundWhere } from '../../lib/listed-artist.js'
import { presignedGetUrl } from '../../lib/minio.js'
import { resolveGatedPlaybackUrl } from '../../lib/playback-url.js'

export function zodError(
  reply: { status: (n: number) => { send: (b: unknown) => unknown } },
  err: { issues: Array<{ message?: string }> },
) {
  return reply.status(400).send({ error: err.issues[0]?.message ?? 'Invalid request body' })
}

/** A track anyone may see in a collection or add to one: public, ready, and
 * not by a suspended or deleted account. */
export const publicCollectionSoundWhere = {
  isPublic: true,
  status: 'READY' as const,
  ...listedArtistSoundWhere,
}

/** Items a public collection surface may show: the owner can keep private,
 * unfinished or draft entries in a public collection, and those stay
 * between them and the editor. Work by a suspended or deleted account drops
 * out of other people's collections too. */
export const publicCollectionItemWhere = {
  OR: [
    { sound: publicCollectionSoundWhere },
    { release: { state: 'PUBLISHED' as const, user: availableUserWhere } },
  ],
}

/** `_count` select for a public collection's `itemCount`: the items the
 * public collection route lists, not private or withdrawn entries. */
export const publicCollectionItemCountSelect = {
  items: { where: publicCollectionItemWhere },
}

/** Collections anyone with the link may open: public ones, plus unlisted
 * ones, which stay out of profiles and discovery but work by link. A
 * suspended or deleted owner's collections open for nobody. */
export const linkReachableCollectionWhere = {
  OR: [{ isPublic: true }, { visibility: 'UNLISTED' as const }],
  user: availableUserWhere,
}

/** Most items a management view (owner or board) returns in one response.
 * Reorder and compaction still read every item, so no collection is ever
 * left half-ordered. */
export const COLLECTION_MGMT_ITEMS_TAKE = 2000

export const collectionItemInclude = {
  sound: {
    select: {
      id: true,
      title: true,
      durationSec: true,
      mp3Key: true,
      flacKey: true,
      bannerUrl: true,
      peaks: true,
      description: true,
      createdAt: true,
      source: true,
      qualityBadge: true,
      embedUri: true,
      embedProvider: true,
      accessMode: true,
      purchaseTierId: true,
      isPublic: true,
      status: true,
      artistName: true,
      channel: {
        select: {
          slug: true,
          userId: true,
          user: { select: { username: true, displayName: true } },
        },
      },
    },
  },
  release: {
    select: {
      id: true,
      title: true,
      type: true,
      smartLinkSlug: true,
      releaseDate: true,
      artworkUrl: true,
      description: true,
      tracks: {
        where: { status: 'READY' },
        orderBy: { position: 'asc' },
        take: 1,
        select: { id: true, title: true, streamKey: true, sourceKey: true },
      },
    },
  },
  addedBy: {
    select: { username: true, displayName: true },
  },
} as const

type NamedUser = { username: string; displayName: string }

export function safeUser<U extends NamedUser>(user: U): U {
  return { ...user, displayName: safeDisplayName(user.displayName, user.username) }
}

/** A collection item whose contributor and track owner are never named by an
 * email address. */
export function withSafeNames<
  T extends {
    addedBy: NamedUser | null
    sound: { channel: { user: NamedUser } } | null
  },
>(item: T): T {
  return {
    ...item,
    addedBy: item.addedBy && safeUser(item.addedBy),
    sound: item.sound && {
      ...item.sound,
      channel: { ...item.sound.channel, user: safeUser(item.sound.channel.user) },
    },
  }
}

/** Who made a collection item's track, never named by an email address. */
export function soundArtist(sound: {
  artistName: string | null
  channel: { user: { username: string; displayName: string } }
}) {
  const { username, displayName } = sound.channel.user
  return {
    username,
    displayName: sound.artistName?.trim() || safeDisplayName(displayName, username),
  }
}

export async function addManagementPlayback<
  T extends {
    items: Array<{
      sound: {
        mp3Key: string | null
        flacKey: string | null
        accessMode: 'FREE' | 'SUBSCRIBERS_ONLY' | 'PURCHASE'
        purchaseTierId: string | null
        isPublic: boolean
        status: string
        artistName: string | null
        channel: { userId: string; user: { username: string; displayName: string } }
      } | null
      release: { tracks: Array<{ streamKey: string | null; sourceKey: string | null }> } | null
      addedBy: NamedUser | null
    }>
  },
>(fastify: FastifyInstance, collection: T, viewerUserId: string) {
  return {
    ...collection,
    items: await Promise.all(
      collection.items.map(async (unsafeItem) => {
        const item = withSafeNames(unsafeItem)
        const soundKey = item.sound ? soundPlaybackKey(item.sound) : null
        const releaseTrack = item.release?.tracks[0]
        const releaseKey = releaseTrack?.streamKey ?? releaseTrack?.sourceKey ?? null
        const playbackKey = soundKey ?? releaseKey
        if (!item.sound) {
          return {
            ...item,
            audioUrl: playbackKey ? await presignedGetUrl(playbackKey, 60 * 60) : null,
          }
        }
        // Someone else's track that has since gone private (or back to
        // processing) stays listed for the owner, but no longer plays.
        const withdrawn =
          item.sound.channel.userId !== viewerUserId &&
          (!item.sound.isPublic || item.sound.status !== 'READY')
        const sound = {
          ...item.sound,
          channel: { ...item.sound.channel, user: undefined },
          artist: soundArtist(item.sound),
        }
        if (withdrawn) return { ...item, sound, audioUrl: null, unavailable: true }
        const { url } = await resolveGatedPlaybackUrl(fastify.prisma, {
          playbackKey,
          artistUserId: item.sound.channel.userId,
          accessMode: item.sound.accessMode,
          purchaseTierId: item.sound.purchaseTierId,
          viewerUserId,
          ttlSec: 60 * 60,
        })
        return { ...item, sound, audioUrl: url }
      }),
    ),
  }
}

type SortableItem = {
  position: number
  sound: { title: string; createdAt: Date } | null
  release: { title: string; releaseDate: Date } | null
}

/** MANUAL keeps drag-reordered position. TIME/NAME and the _DESC twins are
 * computed for display, not written back onto position. */
export function sortCollectionItems<T extends SortableItem>(items: T[], mode: string): T[] {
  const itemTitle = (i: T) => i.sound?.title ?? i.release?.title ?? ''
  const itemTime = (i: T) => i.sound?.createdAt ?? i.release?.releaseDate ?? new Date(0)
  if (mode === 'NAME') {
    return [...items].sort((a, b) => itemTitle(a).localeCompare(itemTitle(b)))
  }
  if (mode === 'NAME_DESC') {
    return [...items].sort((a, b) => itemTitle(b).localeCompare(itemTitle(a)))
  }
  if (mode === 'TIME') {
    return [...items].sort((a, b) => itemTime(a).getTime() - itemTime(b).getTime())
  }
  if (mode === 'TIME_DESC') {
    return [...items].sort((a, b) => itemTime(b).getTime() - itemTime(a).getTime())
  }
  return items
}

/** Position for a track added at the end. Removing a track leaves a gap in
 * the numbering, so the item count is not the last position. */
export async function nextCollectionPosition(
  prisma: PrismaClient | Prisma.TransactionClient,
  collectionId: string,
): Promise<number> {
  const last = await prisma.collectionItem.aggregate({
    where: { collectionId },
    _max: { position: true },
  })
  return (last._max.position ?? 0) + 1
}

/** Move every item from `position` onwards one place down, last one first so
 * no two items share a position on the way. */
export async function makeRoomAtPosition(
  tx: Prisma.TransactionClient,
  collectionId: string,
  position: number,
): Promise<void> {
  const later = await tx.collectionItem.findMany({
    where: { collectionId, position: { gte: position } },
    orderBy: { position: 'desc' },
    select: { id: true, position: true },
  })
  for (const item of later) {
    await tx.collectionItem.update({
      where: { id: item.id },
      data: { position: item.position + 1 },
    })
  }
}

/** Renumber a collection's items 1..n in their current order, after a
 * remove or an insert past the end left a gap. Items whose number changes go
 * through negative numbers first so @@unique([collectionId, position]) never
 * sees two items on one number. */
export async function compactCollectionPositions(
  tx: Prisma.TransactionClient,
  collectionId: string,
): Promise<void> {
  const items = await tx.collectionItem.findMany({
    where: { collectionId },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, position: true },
  })
  const moved = items
    .map((item, index) => ({ id: item.id, from: item.position, to: index + 1 }))
    .filter((item) => item.from !== item.to)
  for (const item of moved) {
    await tx.collectionItem.update({ where: { id: item.id }, data: { position: -item.to } })
  }
  for (const item of moved) {
    await tx.collectionItem.update({ where: { id: item.id }, data: { position: item.to } })
  }
}

/** Puts a collection's items in exactly the order of `itemIds`, numbered
 * 1..n. Returns false, changing nothing, unless `itemIds` names every item
 * in the collection exactly once. */
export async function applyCollectionOrder(
  prisma: PrismaClient,
  collectionId: string,
  itemIds: string[],
): Promise<boolean> {
  const existing = await prisma.collectionItem.findMany({
    where: { collectionId },
    select: { id: true },
  })
  const ids = new Set(existing.map((item) => item.id))
  if (
    itemIds.length !== ids.size ||
    new Set(itemIds).size !== itemIds.length ||
    itemIds.some((id) => !ids.has(id))
  ) {
    return false
  }
  // Two passes: every item first moves to a negative number, so swapping two
  // items never puts both on one number under @@unique([collectionId, position]).
  await prisma.$transaction(async (tx) => {
    for (let i = 0; i < itemIds.length; i++) {
      await tx.collectionItem.update({ where: { id: itemIds[i] }, data: { position: -(i + 1) } })
    }
    for (let i = 0; i < itemIds.length; i++) {
      await tx.collectionItem.update({ where: { id: itemIds[i] }, data: { position: i + 1 } })
    }
  })
  return true
}

/** Adds the 1-based album track number to items listed in position order. */
export function withTrackNumbers<T extends { position: number }>(
  items: T[],
): Array<T & { trackNumber: number }> {
  return items.map((item, index) => ({ ...item, trackNumber: index + 1 }))
}
