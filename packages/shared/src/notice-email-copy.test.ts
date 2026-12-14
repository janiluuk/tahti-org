// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import {
  addonReviewedTitle,
  correctionResolvedCopy,
  membershipEndedCopy,
  membershipRenewalReminderEmail,
  payoutSentCopy,
  fanPaymentFailedCopy,
  formatEurosFor,
  moneyMoveEmailText,
  moneyMoveTitle,
  newsletterConfirmEmail,
  newsletterFooterLines,
  supportReplyCopy,
  supportResolvedCopy,
} from './notice-email-copy.js'

describe('formatEurosFor', () => {
  it('formats euros the local way', () => {
    expect(formatEurosFor('en', 500)).toBe('€5.00')
    expect(formatEurosFor('fi', 1250)).toBe('12,50 €')
  })
})

describe('supportReplyCopy', () => {
  const opts = {
    ticketSubject: 'Upload stuck',
    replyBody: 'Try again now.',
    helpUrl: 'https://app.test/help',
  }

  it('English', () => {
    expect(supportReplyCopy('en', opts)).toEqual({
      notificationTitle: 'Tahti support replied to "Upload stuck"',
      emailSubject: 'Tahti · Re: Upload stuck',
      emailText: 'Try again now.\n\nSee the whole conversation: https://app.test/help',
    })
  })

  it('Finnish', () => {
    expect(supportReplyCopy('fi', opts)).toEqual({
      notificationTitle: 'Tahdin tuki vastasi pyyntöösi ”Upload stuck”',
      emailSubject: 'Tahti · Re: Upload stuck',
      emailText: 'Try again now.\n\nKatso koko keskustelu: https://app.test/help',
    })
  })

  it('sends only the reply to a signed-out requester', () => {
    expect(supportReplyCopy('en', { ...opts, helpUrl: null }).emailText).toBe('Try again now.')
  })
})

describe('supportResolvedCopy', () => {
  const opts = { ticketSubject: 'Upload stuck', helpUrl: 'https://app.test/help' }

  it('English', () => {
    const copy = supportResolvedCopy('en', opts)
    expect(copy.notificationTitle).toBe('Your support request "Upload stuck" was resolved')
    expect(copy.emailSubject).toBe('Tahti · Resolved: Upload stuck')
    expect(copy.emailText).toContain('reply to it and it opens again: https://app.test/help')
  })

  it('Finnish', () => {
    const copy = supportResolvedCopy('fi', opts)
    expect(copy.notificationTitle).toBe('Tukipyyntösi ”Upload stuck” on ratkaistu')
    expect(copy.notificationBody).toBe(
      'Jos jokin on vielä pielessä, vastaa siihen, niin se avautuu uudelleen.',
    )
    expect(copy.emailSubject).toBe('Tahti · Ratkaistu: Upload stuck')
    expect(copy.emailText).toContain('https://app.test/help')
    expect(supportResolvedCopy('fi', { ...opts, helpUrl: null }).emailText).toContain(
      'kirjoita meille uudelleen',
    )
  })
})

describe('correctionResolvedCopy', () => {
  it('English', () => {
    expect(correctionResolvedCopy('en', true).title).toBe('Your correction request was accepted')
    expect(correctionResolvedCopy('en', false).title).toBe('Your correction request was declined')
  })

  it('Finnish', () => {
    expect(correctionResolvedCopy('fi', true)).toEqual({
      title: 'Korjauspyyntösi hyväksyttiin',
      body: 'Hallitus on vastannut korjauspyyntöösi.',
    })
    expect(correctionResolvedCopy('fi', false).title).toBe('Korjauspyyntösi hylättiin')
  })
})

describe('fanPaymentFailedCopy', () => {
  const opts = { artistName: 'Ada', tierName: 'Insider' }

  it('English', () => {
    expect(fanPaymentFailedCopy('en', opts)).toEqual({
      title: "Your payment for Ada's Insider subscription failed",
      body: 'Update your card to keep your fan access.',
    })
  })

  it('Finnish', () => {
    expect(fanPaymentFailedCopy('fi', opts)).toEqual({
      title: 'Maksu fanitilauksestasi epäonnistui (Ada, Insider)',
      body: 'Päivitä korttisi, niin fanietusi jatkuvat.',
    })
  })
})

describe('moneyMoveTitle', () => {
  it('a new fan subscriber', () => {
    const move = {
      kind: 'fan-subscribed',
      fanName: 'Fan 1',
      tierName: 'Insider',
      amountCents: 500,
    } as const
    expect(moneyMoveTitle('en', move)).toBe('Fan 1 subscribed (Insider, €5.00/mo)')
    expect(moneyMoveTitle('fi', move)).toBe('Fan 1 tilasi fanitilauksen (Insider, 5,00 €/kk)')
    expect(moneyMoveTitle('fi', { ...move, fanName: null })).toMatch(/^Joku tilasi/)
  })

  it('a cancelled fan subscription', () => {
    const move = {
      kind: 'fan-cancelled',
      fanName: 'Fan 1',
      tierName: 'Insider',
      perksUntil: new Date('2027-01-31T00:00:00Z'),
    } as const
    expect(moneyMoveTitle('en', move)).toBe(
      'Fan 1 cancelled their Insider subscription (perks until 2027-01-31)',
    )
    expect(moneyMoveTitle('fi', move)).toBe(
      'Fan 1 perui fanitilauksensa (Insider, edut voimassa 2027-01-31 asti)',
    )
  })

  it('a purchase', () => {
    const move = {
      kind: 'purchase',
      buyerName: 'Bea',
      tierName: 'Album',
      amountCents: 1000,
    } as const
    expect(moneyMoveTitle('en', move)).toBe('Bea bought Album (€10.00)')
    expect(moneyMoveTitle('fi', move)).toBe('Bea osti: Album (10,00 €)')
  })

  it('a grant', () => {
    const move = { kind: 'grant', forYear: 2026, amountCents: 12000 } as const
    expect(moneyMoveTitle('en', move)).toBe('You were awarded a 2026 grant of €120.00')
    expect(moneyMoveTitle('fi', move)).toBe('Sinulle myönnettiin vuoden 2026 apuraha, 120,00 €')
  })

  it('the email body says where to turn these off', () => {
    expect(moneyMoveEmailText('en', 'T', 'https://l')).toBe(
      'T\n\nhttps://l\n\nYou can turn these emails off in Settings → Notifications.',
    )
    expect(moneyMoveEmailText('fi', 'T', 'https://l')).toContain('Asetukset → Ilmoitukset')
  })
})

describe('newsletter', () => {
  it('confirmation email', () => {
    const opts = { artistName: 'Ada', confirmUrl: 'https://api.test/c/1' }
    expect(newsletterConfirmEmail('en', opts).subject).toBe('Confirm your subscription to Ada')
    const fi = newsletterConfirmEmail('fi', opts)
    expect(fi.subject).toBe('Vahvista uutiskirjeen tilaus: Ada')
    expect(fi.text).toContain('Vahvista tilaus tästä: https://api.test/c/1')
  })

  it('footer', () => {
    const opts = { artistName: 'Ada', unsubscribeUrl: 'https://u', sourceUrl: 'https://s' }
    expect(newsletterFooterLines('en', opts)).toEqual([
      'You are receiving this because you subscribed to Ada.',
      'Unsubscribe: https://u',
      'Source code: https://s',
    ])
    expect(newsletterFooterLines('fi', opts)).toEqual([
      'Saat tämän viestin, koska tilasit uutiskirjeen artistilta Ada.',
      'Peru tilaus: https://u',
      'Lähdekoodi: https://s',
    ])
  })
})

describe('addonReviewedTitle', () => {
  it("names the decision in the author's language", () => {
    expect(addonReviewedTitle('en', 'APPROVED', 'Lyrics')).toBe(
      'Lyrics was approved and is in the add-on store',
    )
    expect(addonReviewedTitle('fi', 'REJECTED', 'Lyrics')).toBe('Lyrics ei saanut hyväksyntää')
    expect(addonReviewedTitle('fi', 'DISABLED', 'Lyrics')).toBe('Hallitus poisti Lyrics käytöstä')
  })
})

describe('payoutSentCopy', () => {
  it('writes the amount the Finnish way and counts payments', () => {
    const fi = payoutSentCopy('fi', { cents: 1234, payments: 2, revenueUrl: 'https://x/r' })
    expect(fi.title).toBe('12,34 € maksettu sinulle')
    expect(fi.body).toBe('2 fanitilauksen maksusta')
    expect(fi.emailText).toContain('https://x/r')
    expect(fi.emailText).toContain('Asetukset → Ilmoitukset')
    const en = payoutSentCopy('en', { cents: 500, payments: 1, revenueUrl: 'https://x/r' })
    expect(en.title).toBe('€5.00 paid out to you')
    expect(en.body).toBe('From 1 fan subscription payment')
    expect(en.emailSubject).toBe('Tahti · €5.00 paid out to you')
  })
})

describe('membershipEndedCopy', () => {
  it('has a Finnish version', () => {
    expect(membershipEndedCopy('fi').title).toBe('Tahti-jäsenyytesi on päättynyt')
    expect(membershipEndedCopy('en').title).toBe('Your Tahti membership has ended')
  })
})

describe('membershipRenewalReminderEmail', () => {
  const opts = {
    displayName: 'Aino <b>',
    expiresAt: new Date('2027-03-05T00:00:00Z'),
    renewUrl: 'https://tahti.live/settings/account',
  }
  it('dates the Finnish reminder the Finnish way and links to Settings', () => {
    const fi = membershipRenewalReminderEmail('fi', opts)
    expect(fi.subject).toBe('Tahti-jäsenyytesi uusitaan pian')
    expect(fi.text).toContain('noin 5.3.2027')
    expect(fi.text).toContain('https://tahti.live/settings/account')
    expect(fi.html).toContain('Aino &lt;b&gt;')
  })
  it('keeps the English reminder', () => {
    const en = membershipRenewalReminderEmail('en', opts)
    expect(en.subject).toBe('Your Tahti membership renews soon')
    expect(en.text).toContain('around 2027-03-05')
  })
})
