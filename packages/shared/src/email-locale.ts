// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

export type EmailLocale = 'en' | 'fi'

/** Email language from `User.uiLocale`; anything but Finnish gets English. */
export function resolveEmailLocale(uiLocale: string | null | undefined): EmailLocale {
  return uiLocale?.toLowerCase().startsWith('fi') ? 'fi' : 'en'
}

export function emailGreeting(locale: EmailLocale, displayName: string): string {
  return locale === 'fi' ? `Hei ${displayName},` : `Hi ${displayName},`
}

export const EMAIL_SIGN_OFF = '— Tahti ry'

export function escapeEmailHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
