// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { safeDisplayName, securityNotice } from '@tahti/shared'
import { auditLog } from './audit.js'
import { cityFromIp, countryFromIp } from './geoip.js'
import { sendSecurityNotice } from './security-email.js'

/** A new city inside a country the account already signed in from counts
 * as a new place. Set to false to email only for a new country. */
export const NOTICE_ON_NEW_CITY = true

const PLACE_HISTORY = 500

export type SignInPlace = { country: string; city: string | null }

export function signInPlace(ip: string): SignInPlace | null {
  const country = countryFromIp(ip)
  return country ? { country, city: cityFromIp(ip) } : null
}

/** Whether `place` is new against the places of earlier sign-ins. With no
 * earlier located sign-in there is nothing to compare, so it is not new. */
export function isNewPlace(place: SignInPlace, earlier: SignInPlace[]): boolean {
  if (earlier.length === 0) return false
  const sameCountry = earlier.filter((seen) => seen.country === place.country)
  if (sameCountry.length === 0) return true
  if (!NOTICE_ON_NEW_CITY || !place.city) return false
  return !sameCountry.some((seen) => seen.city === place.city)
}

function placeFromMeta(meta: unknown): SignInPlace | null {
  if (!meta || typeof meta !== 'object') return null
  const { country, city } = meta as { country?: unknown; city?: unknown }
  return typeof country === 'string'
    ? { country, city: typeof city === 'string' ? city : null }
    : null
}

/** Records a sign-in (the USER_LOGIN audit entry with its device label and
 * the country and city of the request, never the IP) and emails the account
 * when a device it never used signs in from a city or country it never
 * signed in from. When the place is unknown the new device alone decides.
 * The very first sign-in sends nothing. Never throws. */
export async function recordSignIn(
  prisma: PrismaClient,
  user: { id: string; email: string; username: string; displayName: string | null },
  deviceLabel: string | null,
  log: { warn: (obj: unknown, msg: string) => void },
  ip = '',
): Promise<void> {
  try {
    const place = signInPlace(ip)
    if (deviceLabel) {
      const [earlier, sameDevice] = await Promise.all([
        prisma.auditLog.findMany({
          where: { action: 'USER_LOGIN', actorId: user.id },
          select: { meta: true },
          orderBy: { createdAt: 'desc' },
          take: PLACE_HISTORY,
        }),
        prisma.auditLog.findFirst({
          where: {
            action: 'USER_LOGIN',
            actorId: user.id,
            meta: { path: ['deviceLabel'], equals: deviceLabel },
          },
          select: { id: true },
        }),
      ])
      const earlierPlaces = earlier
        .map((row) => placeFromMeta(row.meta))
        .filter((seen): seen is SignInPlace => seen !== null)
      const notify =
        earlier.length > 0 && !sameDevice && (!place || isNewPlace(place, earlierPlaces))
      if (notify) {
        const locale = await prisma.user.findUnique({
          where: { id: user.id },
          select: { uiLocale: true },
        })
        await sendSecurityNotice(
          {
            to: user.email,
            displayName: safeDisplayName(user.displayName, user.username),
            ...securityNotice(locale?.uiLocale, {
              kind: 'new-sign-in',
              deviceLabel,
              countryCode: place?.country ?? null,
              city: place?.city ?? null,
            }),
          },
          log,
        )
      }
    }
    await auditLog(prisma, {
      action: 'USER_LOGIN',
      actorId: user.id,
      meta: {
        username: user.username,
        deviceLabel,
        ...(place ? { country: place.country, city: place.city } : {}),
      },
    })
  } catch (err) {
    log.warn({ err }, 'sign-in record failed')
  }
}
