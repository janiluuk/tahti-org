// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import {
  accountReinstatedEmail,
  accountSuspendedEmail,
  emailChangeLinkEmail,
  governanceMeetingNoticeEmail,
  meetingTimeLabel,
  verifyEmailEmail,
  passwordResetEmail,
  betaApprovedEmail,
  securityNotice,
  securityNoticeCopy,
  signInPlaceLabel,
  securityNoticeText,
  type SecurityNotice,
} from './account-email-copy.js'
import { resolveEmailLocale } from './email-locale.js'

describe('resolveEmailLocale', () => {
  it('sends Finnish only for a Finnish uiLocale', () => {
    expect(resolveEmailLocale('fi')).toBe('fi')
    expect(resolveEmailLocale('fi-FI')).toBe('fi')
    expect(resolveEmailLocale('en')).toBe('en')
    expect(resolveEmailLocale('de')).toBe('en')
    expect(resolveEmailLocale(null)).toBe('en')
    expect(resolveEmailLocale(undefined)).toBe('en')
  })
})

describe('securityNoticeCopy', () => {
  const cases: Array<[SecurityNotice, string, string, string, string]> = [
    [
      { kind: 'new-sign-in', deviceLabel: 'Firefox on Linux' },
      'New sign-in to your Tahti account',
      'Firefox on Linux',
      'Uusi kirjautuminen Tahti-tilillesi',
      'Asetukset → Tili → Laitteet',
    ],
    [
      { kind: 'password-reset' },
      'Your Tahti password was reset',
      'reset from an emailed link',
      'Tahti-salasanasi nollattiin',
      'kaikki muut laitteet kirjattiin ulos',
    ],
    [
      { kind: 'password-changed' },
      'Your Tahti password was changed',
      'just changed',
      'Tahti-salasanasi vaihdettiin',
      'salasana vaihdettiin juuri',
    ],
    [
      { kind: 'password-added' },
      'A password was added to your Tahti account',
      'also sign in with your email',
      'Tahti-tilillesi lisättiin salasana',
      'sähköpostiosoitteellasi',
    ],
    [
      { kind: 'api-token-created', name: 'CI', tokenPrefix: 'tht_ab', scopes: ['read', 'write'] },
      'A new API token was created on your Tahti account',
      '"CI" (tht_ab…, read + write access)',
      'Tahti-tilillesi luotiin uusi API-avain',
      '”CI” (tht_ab…, oikeudet: read + write)',
    ],
    [
      { kind: 'email-change-requested', newEmail: 'new@example.com' },
      'Someone asked to change your Tahti email address',
      'new@example.com',
      'Tahti-sähköpostiosoitettasi pyydettiin vaihtamaan',
      'Osoitteeseen new@example.com',
    ],
    [
      { kind: 'email-changed', newEmail: 'new@example.com' },
      'Your Tahti email address was changed',
      'now uses new@example.com',
      'Tahti-sähköpostiosoitteesi vaihdettiin',
      'käyttää nyt osoitetta new@example.com',
    ],
    [
      { kind: 'totp-enabled' },
      'Two-step sign-in is on for your Tahti account',
      'backup codes',
      'Kaksivaiheinen tunnistus on päällä Tahti-tililläsi',
      'varakoodit',
    ],
    [
      { kind: 'totp-disabled' },
      'Two-step sign-in is off for your Tahti account',
      'only your password',
      'Kaksivaiheinen tunnistus on pois päältä Tahti-tililläsi',
      'pelkkä salasana',
    ],
  ]

  it.each(cases)('%o in English and Finnish', (notice, enSubject, enWhat, fiSubject, fiWhat) => {
    const en = securityNoticeCopy('en', notice)
    expect(en.subject).toBe(enSubject)
    expect(en.what).toContain(enWhat)
    const fi = securityNoticeCopy('fi', notice)
    expect(fi.subject).toBe(fiSubject)
    expect(fi.what).toContain(fiWhat)
  })

  it('picks the language from uiLocale, falling back to English', () => {
    expect(securityNotice('fi', { kind: 'password-changed' })).toMatchObject({
      locale: 'fi',
      subject: 'Tahti-salasanasi vaihdettiin',
    })
    expect(securityNotice(null, { kind: 'password-changed' })).toMatchObject({
      locale: 'en',
      subject: 'Your Tahti password was changed',
    })
  })

  it('wraps the notice with a greeting and what to do if it was not them', () => {
    const opts = { displayName: 'Aino', what: 'X happened.', supportInbox: 'help@tahti.live' }
    expect(securityNoticeText('en', opts)).toBe(
      [
        'Hi Aino,',
        '',
        'X happened.',
        '',
        "If this wasn't you, reset your password straight away and write to help@tahti.live.",
        '',
        '— Tahti ry',
      ].join('\n'),
    )
    const fi = securityNoticeText('fi', opts)
    expect(fi.startsWith('Hei Aino,\n')).toBe(true)
    expect(fi).toContain('Jos tämä et ollut sinä, nollaa salasanasi heti')
  })
})

describe('passwordResetEmail', () => {
  const opts = { displayName: 'Aino <3', resetUrl: 'https://app.test/reset-password?token=t' }

  it('English', () => {
    const mail = passwordResetEmail('en', opts)
    expect(mail.subject).toBe('Reset your Tahti password')
    expect(mail.text).toContain('Hi Aino <3,')
    expect(mail.text).toContain(opts.resetUrl)
    expect(mail.html).toContain('Hi Aino &lt;3,')
  })

  it('Finnish', () => {
    const mail = passwordResetEmail('fi', opts)
    expect(mail.subject).toBe('Nollaa Tahti-salasanasi')
    expect(mail.text).toContain('Hei Aino <3,')
    expect(mail.text).toContain('Linkki vanhenee tunnin kuluttua.')
    expect(mail.html).toContain(`<a href="${opts.resetUrl}">Nollaa salasana</a>`)
  })
})

describe('emailChangeLinkEmail', () => {
  const opts = { displayName: 'Aino', confirmUrl: 'https://app.test/email-change?token=t' }

  it('English', () => {
    const mail = emailChangeLinkEmail('en', opts)
    expect(mail.subject).toBe('Confirm your new Tahti email address')
    expect(mail.text).toContain(opts.confirmUrl)
  })

  it('Finnish', () => {
    const mail = emailChangeLinkEmail('fi', opts)
    expect(mail.subject).toBe('Vahvista uusi Tahti-sähköpostiosoitteesi')
    expect(mail.text).toContain('Hei Aino,')
    expect(mail.text).toContain(opts.confirmUrl)
    expect(mail.text).toContain('Linkki vanhenee 24 tunnin kuluttua.')
  })
})

describe('new sign-in place', () => {
  it("names the city and country in the reader's language", () => {
    const notice = {
      kind: 'new-sign-in' as const,
      deviceLabel: 'Safari on iPhone',
      countryCode: 'FI',
      city: 'Tampere',
    }
    expect(securityNoticeCopy('en', notice).what).toContain('Safari on iPhone, in Tampere, Finland')
    expect(securityNoticeCopy('fi', notice).what).toContain('Safari on iPhone (Tampere, Suomi)')
    expect(signInPlaceLabel('en', 'SE', null)).toBe('Sweden')
    expect(signInPlaceLabel('en', null, 'Oslo')).toBeNull()
    expect(securityNoticeCopy('en', { kind: 'new-sign-in', deviceLabel: 'X' }).what).toContain(
      "hasn't used before: X.",
    )
  })
})

describe('verifyEmailEmail', () => {
  it('asks a Finnish account to verify in Finnish', () => {
    const fi = verifyEmailEmail('fi', {
      displayName: 'Aino',
      verifyUrl: 'https://t/verify?token=x',
    })
    expect(fi.subject).toBe('Vahvista Tahti-sähköpostiosoitteesi')
    expect(fi.text).toContain('https://t/verify?token=x')
    expect(fi.html).toContain('Vahvista sähköpostiosoite')
    expect(verifyEmailEmail('en', { displayName: 'A', verifyUrl: 'u' }).subject).toBe(
      'Verify your Tahti email address',
    )
  })
})

describe('account suspension emails', () => {
  it('tells a Finnish account it was suspended, with the reason escaped in HTML', () => {
    const fi = accountSuspendedEmail('fi', {
      displayName: 'Aino',
      reason: 'Spam <uploads>',
      supportInbox: 'tuki@tahti.live',
    })
    expect(fi.subject).toBe('Tahti-tilisi on jäädytetty')
    expect(fi.text).toContain('Syy: Spam <uploads>')
    expect(fi.html).toContain('Syy: Spam &lt;uploads&gt;')
    expect(fi.text).toContain('tuki@tahti.live')
  })
  it('tells a Finnish account it can sign in again', () => {
    const fi = accountReinstatedEmail('fi', { displayName: 'Aino', signInUrl: 'https://t/login' })
    expect(fi.subject).toBe('Tahti-tilisi on taas käytössä')
    expect(fi.text).toContain('https://t/login')
    expect(accountReinstatedEmail('en', { displayName: 'A', signInUrl: 'u' }).subject).toBe(
      'Your Tahti account is active again',
    )
  })
})

describe('governanceMeetingNoticeEmail', () => {
  const at = new Date('2027-01-12T16:00:00Z')
  it("gives the time in Helsinki, written the reader's way", () => {
    expect(meetingTimeLabel('en', at)).toBe('Tue 12 Jan 2027, 18:00 (Helsinki time)')
    expect(meetingTimeLabel('fi', at)).toBe('ti 12.1.2027 klo 18.00 (Suomen aikaa)')
  })
  it('writes the Finnish notice with the meeting kind in words', () => {
    const fi = governanceMeetingNoticeEmail('fi', {
      displayName: 'Aino',
      meetingTitle: 'Vuosikokous',
      meetingType: 'GENERAL',
      scheduledAt: at,
      location: 'Helsinki',
      remoteUrl: null,
      agendaItems: [{ position: 1, title: 'Avaus' }],
    })
    expect(fi.subject).toBe('Kokouskutsu: Vuosikokous')
    expect(fi.text).toContain('(yhdistyksen kokous)')
    expect(fi.text).toContain('Aika: ti 12.1.2027 klo 18.00')
    expect(fi.text).toContain('Esityslista:\n1. Avaus')
    expect(fi.text).not.toContain('GENERAL')
  })
})

describe('betaApprovedEmail', () => {
  it('invites in Finnish or English with the setup link', () => {
    const fi = betaApprovedEmail('fi', {
      displayName: 'Aino',
      setupUrl: 'https://tahti.live/setup-password?token=t',
    })
    expect(fi.subject).toBe('Tahti-betakutsusi – luo salasanasi')
    expect(fi.text).toContain('Linkki vanhenee 7 päivän kuluttua.')
    expect(fi.text).toContain('https://tahti.live/setup-password?token=t')
    const en = betaApprovedEmail('en', {
      displayName: '<b>Al</b>',
      setupUrl: 'https://tahti.live/setup-password?token=t',
    })
    expect(en.subject).toBe('Your Tahti beta invite — create your password')
    expect(en.html).toContain('&lt;b&gt;Al&lt;/b&gt;')
  })
})
