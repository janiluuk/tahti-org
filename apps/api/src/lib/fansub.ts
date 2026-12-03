// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { computeFanSubSplit } from '@tahti/ledger'
import { stripeEnabled } from './stripe.js'
import { auditLog } from './audit.js'
import { announceMoneyMove } from './money-moves.js'
import { safeDisplayName } from '@tahti/shared'

// Shared fan-subscription lifecycle used by both the dev/test direct-activation
// path and the production Stripe webhook handler, so the two never diverge.

export interface ActivateInput {
  artistUserId: string
  subscriberUserId: string
  tierName: string
  amountCents: number
  stripeSubscriptionId: string
  currentPeriodEnd: Date
  /** Stripe will not renew it: store CANCELED (perks run to period end) instead of ACTIVE. */
  cancelAtPeriodEnd?: boolean
}

/** Subscriptions created by the dev/test direct-activation path have no Stripe counterpart. */
export function isDevStubSubscriptionId(stripeSubscriptionId: string): boolean {
  return stripeSubscriptionId.startsWith('dev_')
}

// Upserts the subscription (idempotent on the artist/subscriber pair): ACTIVE, or
// CANCELED when Stripe is set to stop renewing it.
export async function activateSubscription(prisma: PrismaClient, input: ActivateInput) {
  const existed = await prisma.fanSubscription.findUnique({
    where: {
      artistUserId_subscriberUserId: {
        artistUserId: input.artistUserId,
        subscriberUserId: input.subscriberUserId,
      },
    },
    select: { subscriberUserId: true, canceledAt: true },
  })
  const state = input.cancelAtPeriodEnd ? 'CANCELED' : 'ACTIVE'
  const canceledAt = input.cancelAtPeriodEnd ? (existed?.canceledAt ?? new Date()) : null

  const result = await prisma.fanSubscription.upsert({
    where: {
      artistUserId_subscriberUserId: {
        artistUserId: input.artistUserId,
        subscriberUserId: input.subscriberUserId,
      },
    },
    update: {
      tierName: input.tierName,
      amountCents: input.amountCents,
      stripeSubscriptionId: input.stripeSubscriptionId,
      state,
      currentPeriodEnd: input.currentPeriodEnd,
      canceledAt,
    },
    create: {
      artistUserId: input.artistUserId,
      subscriberUserId: input.subscriberUserId,
      tierName: input.tierName,
      amountCents: input.amountCents,
      stripeSubscriptionId: input.stripeSubscriptionId,
      state,
      currentPeriodEnd: input.currentPeriodEnd,
      canceledAt,
    },
  })

  // Only the first activation is a "new subscriber" event — a renewal or a
  // tier change re-upserts the same row and shouldn't re-fire it.
  if (!existed) {
    await auditLog(prisma, {
      action: 'FAN_SUBSCRIPTION_CREATE',
      actorId: input.subscriberUserId,
      targetId: input.artistUserId,
      meta: { tierName: input.tierName, amountCents: input.amountCents },
    })
    const subscriber = await prisma.user.findUnique({
      where: { id: input.subscriberUserId },
      select: { username: true, displayName: true },
    })
    const name = subscriber ? safeDisplayName(subscriber.displayName, subscriber.username) : null
    await announceMoneyMove(prisma, input.artistUserId, {
      type: 'NEW_FAN_SUBSCRIBER',
      actorUserId: input.subscriberUserId,
      move: {
        kind: 'fan-subscribed',
        fanName: name,
        tierName: input.tierName,
        amountCents: input.amountCents,
      },
      url: '/studio/revenue',
    })
  }

  return result
}

// Records a single billing-period payment: a PAID payout row (with the fee
// split) plus the three transparency ledger entries (gross in, net to artist,
// 2% operational fee). Passthrough — fan-sub money is not org revenue.
export async function recordFanSubPayment(
  prisma: PrismaClient,
  args: {
    subscriptionId: string
    artistUserId: string
    grossCents: number
    periodStart: Date
    periodEnd: Date
  },
) {
  const split = computeFanSubSplit(args.grossCents)
  // With Connect destination charges, net funds route on payment; cron marks PAID.
  const settleNow = !stripeEnabled

  return prisma.$transaction(async (tx) => {
    const payout = await tx.fanSubPayout.create({
      data: {
        fanSubscriptionId: args.subscriptionId,
        artistUserId: args.artistUserId,
        forPeriodStart: args.periodStart,
        forPeriodEnd: args.periodEnd,
        grossCents: split.grossCents,
        stripeFeeCents: split.stripeFeeCents,
        orgFeeCents: split.orgFeeCents,
        netToArtistCents: split.netToArtistCents,
        state: settleNow ? 'PAID' : 'PENDING',
        paidAt: settleNow ? new Date() : null,
        stripeTransferId: settleNow ? 'dev_settled' : null,
      },
    })

    const ref = `fansub:${args.subscriptionId}:${args.periodStart.toISOString()}`
    await tx.ledgerEntry.createMany({
      data: [
        {
          category: 'FAN_SUB_GROSS_RECEIVED',
          amountCents: BigInt(split.grossCents),
          description: `Fan-sub gross received (artist ${args.artistUserId})`,
          externalRef: `${ref}:gross`,
          periodStart: args.periodStart,
          periodEnd: args.periodEnd,
          createdBy: 'system',
        },
        {
          category: 'FAN_SUB_NET_TO_ARTIST',
          amountCents: BigInt(split.netToArtistCents),
          description: `Fan-sub net paid to artist (artist ${args.artistUserId})`,
          externalRef: `${ref}:net`,
          periodStart: args.periodStart,
          periodEnd: args.periodEnd,
          createdBy: 'system',
        },
        {
          category: 'FAN_SUB_OPERATIONAL_FEE',
          amountCents: BigInt(split.orgFeeCents),
          description: `Fan-sub 2% operational fee (artist ${args.artistUserId})`,
          externalRef: `${ref}:fee`,
          periodStart: args.periodStart,
          periodEnd: args.periodEnd,
          createdBy: 'system',
        },
      ],
    })

    return payout
  })
}

// True if the subscriber has an ACTIVE subscription to the artist that hasn't
// lapsed. Used for the 5× paid-download weight (M18) and access gating.
export async function isActiveFanSubscriber(
  prisma: PrismaClient,
  artistUserId: string,
  subscriberUserId: string,
): Promise<boolean> {
  const sub = await prisma.fanSubscription.findUnique({
    where: { artistUserId_subscriberUserId: { artistUserId, subscriberUserId } },
    select: { state: true, currentPeriodEnd: true },
  })
  if (!sub) return false
  const now = new Date()
  if (sub.state === 'EXPIRED' || sub.state === 'PAST_DUE') return false
  if (sub.state === 'ACTIVE') return sub.currentPeriodEnd > now
  if (sub.state === 'CANCELED') {
    const graceEnd = new Date(sub.currentPeriodEnd.getTime() + 7 * 24 * 60 * 60 * 1000)
    return now < graceEnd
  }
  return false
}

/** User or Stripe canceled — perks continue until currentPeriodEnd. The
 * artist hears about it once, the way they hear about new subscribers; a
 * repeat (the fan's cancel, then Stripe's webhook for it) is silent. */
export async function markFanSubCanceledAtPeriodEnd(
  prisma: PrismaClient,
  opts: { subscriptionId?: string; stripeSubscriptionId?: string },
) {
  const where = opts.subscriptionId
    ? { id: opts.subscriptionId }
    : { stripeSubscriptionId: opts.stripeSubscriptionId! }

  const newlyCanceled = await prisma.fanSubscription.findMany({
    where: { ...where, state: 'ACTIVE' },
    select: {
      artistUserId: true,
      subscriberUserId: true,
      tierName: true,
      currentPeriodEnd: true,
      subscriber: { select: { username: true, displayName: true } },
    },
  })
  const result = await prisma.fanSubscription.updateMany({
    where,
    data: { state: 'CANCELED', canceledAt: new Date() },
  })
  for (const sub of newlyCanceled) {
    const name = safeDisplayName(sub.subscriber.displayName, sub.subscriber.username)
    await announceMoneyMove(prisma, sub.artistUserId, {
      type: 'FAN_SUB_CANCELED',
      actorUserId: sub.subscriberUserId,
      move: {
        kind: 'fan-cancelled',
        fanName: name,
        tierName: sub.tierName,
        perksUntil: sub.currentPeriodEnd,
      },
      url: '/studio/revenue',
    })
  }
  return result
}

const GRACE_MS = 7 * 24 * 60 * 60 * 1000

/** Close subscriptions past access window (period end, or period end + 7d if canceled). */
export async function expireLapsedFanSubscriptions(prisma: PrismaClient) {
  const now = new Date()
  const graceCutoff = new Date(now.getTime() - GRACE_MS)
  const active = await prisma.fanSubscription.updateMany({
    where: { state: 'ACTIVE', currentPeriodEnd: { lt: now } },
    data: { state: 'EXPIRED' },
  })
  const canceled = await prisma.fanSubscription.updateMany({
    where: { state: 'CANCELED', currentPeriodEnd: { lt: graceCutoff } },
    data: { state: 'EXPIRED' },
  })
  return active.count + canceled.count
}
