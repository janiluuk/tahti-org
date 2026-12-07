// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { safeDisplayName, securityNotice } from '@tahti/shared'
import { sendSecurityNotice } from './security-email.js'

export type PayoutNoticeKind =
  'payout-account-created' | 'payouts-enabled' | 'payouts-paused' | 'payout-bank-changed'

/** Emails the owner of a Stripe Connect account when its payout set-up
 * changes, so a hijacked account cannot quietly redirect an artist's money. */
export async function notifyPayoutChange(
  prisma: PrismaClient,
  where: { userId: string } | { accountId: string },
  kind: PayoutNoticeKind,
  log: { warn: (obj: unknown, msg: string) => void },
): Promise<void> {
  const user = await prisma.user.findFirst({
    where: 'userId' in where ? { id: where.userId } : { stripeConnectAccountId: where.accountId },
    select: { email: true, displayName: true, username: true, uiLocale: true },
  })
  if (!user?.email) return
  await sendSecurityNotice(
    {
      to: user.email,
      displayName: safeDisplayName(user.displayName, user.username),
      ...securityNotice(user.uiLocale, { kind }),
    },
    log,
  )
}
