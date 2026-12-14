// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { Prisma, PrismaClient } from '@tahti/db'
import {
  computeListeningPartyTimeline,
  containsEmailAddress,
  listeningPartyDurationSec,
  type ListeningPartyDto,
  type ListeningPartySummaryDto,
  type ListeningPartyTimeline,
} from '@tahti/shared'
import { config } from '../config.js'
import { resolveReleaseArtworkUrl } from './release-artwork.js'
import { liveHlsUrl } from './stream-quality.js'
import { userName } from './safe-names.js'
import { stripeEnabled } from './stripe.js'

// Checkout charges in euros (see createPurchaseCheckoutSession).
const PURCHASE_CURRENCY = 'EUR'

export const listeningPartySelect = {
  id: true,
  releaseId: true,
  channelId: true,
  hostUserId: true,
  startAt: true,
  hostNote: true,
  canceledAt: true,
  chatSlowModeSec: true,
  playoutStartedAt: true,
  playoutEndedAt: true,
  channel: {
    select: {
      slug: true,
      state: true,
      storeEnabled: true,
      broadcasts: { where: { endedAt: null }, select: { id: true }, take: 1 },
      user: { select: { username: true, displayName: true, avatarUrl: true, tier: true } },
    },
  },
  host: { select: { username: true, displayName: true, avatarUrl: true } },
  release: {
    select: {
      id: true,
      userId: true,
      title: true,
      type: true,
      artworkUrl: true,
      artworkKey: true,
      smartLinkSlug: true,
      releaseDate: true,
      state: true,
      description: true,
      commentary: true,
      credits: true,
      pLine: true,
      cLine: true,
      labelImprint: true,
      tracks: {
        orderBy: { position: 'asc' },
        select: {
          id: true,
          position: true,
          title: true,
          durationSec: true,
          credits: true,
        },
      },
    },
  },
} satisfies Prisma.ListeningPartySelect

export type ListeningPartyRow = Prisma.ListeningPartyGetPayload<{
  select: typeof listeningPartySelect
}>

/** A release nobody outside the party may stream yet: not published, or
 * published with a release date still ahead. */
export function isPreRelease(
  release: { state: string; releaseDate: Date | null },
  now: Date,
): boolean {
  if (release.state !== 'PUBLISHED') return true
  return release.releaseDate !== null && release.releaseDate.getTime() > now.getTime()
}

export function partyTimeline(
  party: Pick<ListeningPartyRow, 'startAt' | 'canceledAt'> & {
    release: { tracks: { id: string; position: number; durationSec: number | null }[] }
  },
  now: Date,
): ListeningPartyTimeline {
  return computeListeningPartyTimeline({
    startAt: party.startAt,
    tracks: party.release.tracks,
    canceledAt: party.canceledAt,
    now,
  })
}

type Credit = { role: string; name: string; artistUsername?: string | null }

/** Credits are free text typed by the artist; anything that isn't a
 * well-formed credit, or names someone by email address, is left out. */
function publicCredits(raw: unknown): Credit[] {
  if (!Array.isArray(raw)) return []
  const out: Credit[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const { role, name, artistUsername } = entry as Record<string, unknown>
    if (typeof role !== 'string' || typeof name !== 'string' || !name.trim()) continue
    if (containsEmailAddress(name)) continue
    out.push({
      role,
      name,
      artistUsername: typeof artistUsername === 'string' ? artistUsername : null,
    })
  }
  return out
}

/** The channel has no name of its own; it goes by its owner's public name. */
function channelView(party: ListeningPartyRow) {
  return {
    slug: party.channel.slug,
    name: userName(party.channel.user),
    avatarUrl: party.channel.user.avatarUrl,
  }
}

export async function buildListeningPartySummary(
  party: ListeningPartyRow,
  now: Date,
): Promise<ListeningPartySummaryDto> {
  const timeline = partyTimeline(party, now)
  return {
    id: party.id,
    state: timeline.state,
    startAt: party.startAt.toISOString(),
    endAt: timeline.endAt.toISOString(),
    release: {
      id: party.release.id,
      title: party.release.title,
      artworkUrl: await resolveReleaseArtworkUrl(party.release),
    },
    channel: { slug: party.channel.slug, name: userName(party.channel.user) },
  }
}

/**
 * The host channel's own stream URL while the party is airing on it: the
 * worker switched the channel's rotation to the party, the channel is on air
 * and no live broadcast has taken the stream over.
 */
export function partyStreamUrl(
  party: Pick<ListeningPartyRow, 'playoutStartedAt' | 'playoutEndedAt' | 'channel'>,
  state: ListeningPartyDto['state'],
): string | null {
  const { channel } = party
  if (state !== 'LIVE' || !party.playoutStartedAt || party.playoutEndedAt) return null
  if (channel.state !== 'LIVE' || channel.broadcasts.length > 0) return null
  return liveHlsUrl(config.hlsBaseUrl, channel.slug, channel.user.tier)
}

export async function buildListeningPartyDto(
  prisma: PrismaClient,
  party: ListeningPartyRow,
  now: Date,
): Promise<ListeningPartyDto> {
  const timeline = partyTimeline(party, now)
  const { release } = party
  const preRelease = isPreRelease(release, now)
  const purchaseTiers = await hostPurchaseTiers(prisma, party)

  return {
    id: party.id,
    state: timeline.state,
    startAt: party.startAt.toISOString(),
    endAt: timeline.endAt.toISOString(),
    serverNow: now.toISOString(),
    hostNote: party.hostNote,
    chatSlowModeSec: party.chatSlowModeSec,
    streamUrl: partyStreamUrl(party, timeline.state),
    channel: channelView(party),
    host: {
      username: party.host.username,
      displayName: userName(party.host),
      avatarUrl: party.host.avatarUrl,
    },
    release: {
      id: release.id,
      title: release.title,
      type: release.type,
      artworkUrl: await resolveReleaseArtworkUrl(release),
      // The smart link page only resolves published releases.
      smartLinkSlug: release.state === 'PUBLISHED' ? release.smartLinkSlug : null,
      releaseDate: release.releaseDate ? release.releaseDate.toISOString() : null,
      isPreRelease: preRelease,
      description: release.description,
      commentary: release.commentary,
      credits: publicCredits(release.credits),
      pLine: release.pLine,
      cLine: release.cLine,
      labelImprint: release.labelImprint,
    },
    tracks: release.tracks.map((t) => ({
      id: t.id,
      position: t.position,
      title: t.title,
      durationSec: t.durationSec ?? 0,
      credits: publicCredits(t.credits),
    })),
    nowPlaying: timeline.nowPlaying,
    purchaseTiers,
  }
}

/** The host's active one-time purchase tiers, when their store is open and
 * can take payments; checkout stays on the artist's tier checkout route. */
async function hostPurchaseTiers(
  prisma: PrismaClient,
  party: ListeningPartyRow,
): Promise<ListeningPartyDto['purchaseTiers']> {
  if (!party.channel.storeEnabled) return []
  const host = await prisma.user.findUnique({
    where: { id: party.hostUserId },
    select: { stripeConnectChargesEnabled: true },
  })
  if (!host || (stripeEnabled && !host.stripeConnectChargesEnabled)) return []
  const tiers = await prisma.purchaseTier.findMany({
    where: { artistUserId: party.hostUserId, active: true },
    orderBy: { position: 'asc' },
    select: { id: true, name: true, description: true, priceCents: true, priceOptional: true },
  })
  return tiers.map((t) => ({ ...t, currency: PURCHASE_CURRENCY }))
}

/** How far back a party may have started and still be playing. Bounds the
 * queries for overlapping or live parties so ended ones don't pile up in
 * them; a party older than this would need a release over a week long. */
export const PARTY_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000

/** Parties on a channel whose play window overlaps [startAt, endAt). */
export async function findOverlappingParty(
  db: Pick<PrismaClient, 'listeningParty'>,
  args: { channelId: string; startAt: Date; endAt: Date; excludeId?: string },
): Promise<{ id: string } | null> {
  const candidates = await db.listeningParty.findMany({
    where: {
      channelId: args.channelId,
      canceledAt: null,
      startAt: { lt: args.endAt, gte: new Date(args.startAt.getTime() - PARTY_LOOKBACK_MS) },
      ...(args.excludeId ? { id: { not: args.excludeId } } : {}),
    },
    select: {
      id: true,
      startAt: true,
      release: { select: { tracks: { select: { durationSec: true } } } },
    },
  })
  for (const c of candidates) {
    const endMs = c.startAt.getTime() + listeningPartyDurationSec(c.release.tracks) * 1000
    if (endMs > args.startAt.getTime()) return { id: c.id }
  }
  return null
}
