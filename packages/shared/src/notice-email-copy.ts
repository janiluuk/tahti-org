// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { escapeEmailHtml, type EmailLocale } from './email-locale.js'

/** "€5.00" in English, "5,00 €" in Finnish. */
export function formatEurosFor(locale: EmailLocale, cents: number): string {
  const amount = (cents / 100).toFixed(2)
  return locale === 'fi' ? `${amount.replace('.', ',')} €` : `€${amount}`
}

export function supportReplyCopy(
  locale: EmailLocale,
  opts: { ticketSubject: string; replyBody: string; helpUrl: string | null },
): { notificationTitle: string; emailSubject: string; emailText: string } {
  const fi = locale === 'fi'
  const seeAll = opts.helpUrl
    ? fi
      ? `\n\nKatso koko keskustelu: ${opts.helpUrl}`
      : `\n\nSee the whole conversation: ${opts.helpUrl}`
    : ''
  return {
    notificationTitle: fi
      ? `Tahdin tuki vastasi pyyntöösi ”${opts.ticketSubject}”`
      : `Tahti support replied to "${opts.ticketSubject}"`,
    emailSubject: `Tahti · Re: ${opts.ticketSubject}`,
    emailText: `${opts.replyBody}${seeAll}`,
  }
}

export function supportResolvedCopy(
  locale: EmailLocale,
  opts: { ticketSubject: string; helpUrl: string | null },
): {
  notificationTitle: string
  notificationBody: string
  emailSubject: string
  emailText: string
} {
  if (locale === 'fi') {
    return {
      notificationTitle: `Tukipyyntösi ”${opts.ticketSubject}” on ratkaistu`,
      notificationBody: 'Jos jokin on vielä pielessä, vastaa siihen, niin se avautuu uudelleen.',
      emailSubject: `Tahti · Ratkaistu: ${opts.ticketSubject}`,
      emailText: opts.helpUrl
        ? `Tahdin hallitus merkitsi tukipyyntösi ratkaistuksi. Jos jokin on vielä pielessä, vastaa siihen, niin se avautuu uudelleen: ${opts.helpUrl}`
        : 'Tahdin hallitus merkitsi tukipyyntösi ratkaistuksi. Jos jokin on vielä pielessä, kirjoita meille uudelleen.',
    }
  }
  return {
    notificationTitle: `Your support request "${opts.ticketSubject}" was resolved`,
    notificationBody: 'Reply to it if something is still wrong and it opens again.',
    emailSubject: `Tahti · Resolved: ${opts.ticketSubject}`,
    emailText: opts.helpUrl
      ? `The Tahti board marked your support request resolved. If something is still wrong, reply to it and it opens again: ${opts.helpUrl}`
      : 'The Tahti board marked your support request resolved. If something is still wrong, write to us again.',
  }
}

export function correctionResolvedCopy(
  locale: EmailLocale,
  accepted: boolean,
): { title: string; body: string } {
  if (locale === 'fi') {
    return {
      title: accepted ? 'Korjauspyyntösi hyväksyttiin' : 'Korjauspyyntösi hylättiin',
      body: 'Hallitus on vastannut korjauspyyntöösi.',
    }
  }
  return {
    title: accepted
      ? 'Your correction request was accepted'
      : 'Your correction request was declined',
    body: 'The board has answered your correction request.',
  }
}

export function fanPaymentFailedCopy(
  locale: EmailLocale,
  opts: { artistName: string; tierName: string },
): { title: string; body: string } {
  if (locale === 'fi') {
    return {
      title: `Maksu fanitilauksestasi epäonnistui (${opts.artistName}, ${opts.tierName})`,
      body: 'Päivitä korttisi, niin fanietusi jatkuvat.',
    }
  }
  return {
    title: `Your payment for ${opts.artistName}'s ${opts.tierName} subscription failed`,
    body: 'Update your card to keep your fan access.',
  }
}

export type MoneyMove =
  | { kind: 'fan-subscribed'; fanName: string | null; tierName: string; amountCents: number }
  | { kind: 'fan-cancelled'; fanName: string; tierName: string; perksUntil: Date }
  | { kind: 'purchase'; buyerName: string; tierName: string; amountCents: number }
  | { kind: 'grant'; forYear: number; amountCents: number }

export function moneyMoveTitle(locale: EmailLocale, move: MoneyMove): string {
  const fi = locale === 'fi'
  switch (move.kind) {
    case 'fan-subscribed': {
      const amount = formatEurosFor(locale, move.amountCents)
      return fi
        ? `${move.fanName ?? 'Joku'} tilasi fanitilauksen (${move.tierName}, ${amount}/kk)`
        : `${move.fanName ?? 'Someone'} subscribed (${move.tierName}, ${amount}/mo)`
    }
    case 'fan-cancelled': {
      const until = move.perksUntil.toISOString().slice(0, 10)
      return fi
        ? `${move.fanName} perui fanitilauksensa (${move.tierName}, edut voimassa ${until} asti)`
        : `${move.fanName} cancelled their ${move.tierName} subscription (perks until ${until})`
    }
    case 'purchase': {
      const amount = formatEurosFor(locale, move.amountCents)
      return fi
        ? `${move.buyerName} osti: ${move.tierName} (${amount})`
        : `${move.buyerName} bought ${move.tierName} (${amount})`
    }
    case 'grant': {
      const amount = formatEurosFor(locale, move.amountCents)
      return fi
        ? `Sinulle myönnettiin vuoden ${move.forYear} apuraha, ${amount}`
        : `You were awarded a ${move.forYear} grant of ${amount}`
    }
  }
}

export function moneyMoveEmailText(locale: EmailLocale, title: string, link: string): string {
  const turnOff =
    locale === 'fi'
      ? 'Voit poistaa nämä sähköpostit käytöstä kohdassa Asetukset → Ilmoitukset.'
      : 'You can turn these emails off in Settings → Notifications.'
  return `${title}\n\n${link}\n\n${turnOff}`
}

export function newsletterConfirmEmail(
  locale: EmailLocale,
  opts: { artistName: string; confirmUrl: string },
): { subject: string; text: string } {
  if (locale === 'fi') {
    return {
      subject: `Vahvista uutiskirjeen tilaus: ${opts.artistName}`,
      text: `Vahvista tilaus tästä: ${opts.confirmUrl}\n\nJos et tilannut uutiskirjettä, jätä tämä viesti huomiotta.`,
    }
  }
  return {
    subject: `Confirm your subscription to ${opts.artistName}`,
    text: `Click to confirm: ${opts.confirmUrl}\n\nIf you didn't subscribe, ignore this email.`,
  }
}

/** The lines under an artist's newsletter: why it came and how to stop it. */
export function newsletterFooterLines(
  locale: EmailLocale,
  opts: { artistName: string; unsubscribeUrl: string; sourceUrl: string },
): string[] {
  if (locale === 'fi') {
    return [
      `Saat tämän viestin, koska tilasit uutiskirjeen artistilta ${opts.artistName}.`,
      `Peru tilaus: ${opts.unsubscribeUrl}`,
      `Lähdekoodi: ${opts.sourceUrl}`,
    ]
  }
  return [
    `You are receiving this because you subscribed to ${opts.artistName}.`,
    `Unsubscribe: ${opts.unsubscribeUrl}`,
    `Source code: ${opts.sourceUrl}`,
  ]
}

export type AddonReviewOutcome = 'APPROVED' | 'REJECTED' | 'DISABLED'

export function addonReviewedTitle(
  locale: EmailLocale,
  outcome: AddonReviewOutcome,
  name: string,
): string {
  if (locale === 'fi') {
    if (outcome === 'APPROVED') return `${name} hyväksyttiin ja on nyt lisäosakaupassa`
    if (outcome === 'REJECTED') return `${name} ei saanut hyväksyntää`
    return `Hallitus poisti ${name} käytöstä`
  }
  if (outcome === 'APPROVED') return `${name} was approved and is in the add-on store`
  if (outcome === 'REJECTED') return `${name} was not approved`
  return `The board disabled ${name}`
}

export function payoutSentCopy(
  locale: EmailLocale,
  opts: { cents: number; payments: number; revenueUrl: string },
): { title: string; body: string; emailSubject: string; emailText: string } {
  const amount = formatEurosFor(locale, opts.cents)
  if (locale === 'fi') {
    const title = `${amount} maksettu sinulle`
    const body =
      opts.payments === 1
        ? 'Yhdestä fanitilauksen maksusta'
        : `${opts.payments} fanitilauksen maksusta`
    return {
      title,
      body,
      emailSubject: `Tahti · ${title}`,
      emailText: `${title}\n${body}.\n\n${opts.revenueUrl}\n\nVoit poistaa nämä sähköpostit käytöstä kohdassa Asetukset → Ilmoitukset.`,
    }
  }
  const title = `${amount} paid out to you`
  const body = `From ${opts.payments} fan subscription payment${opts.payments === 1 ? '' : 's'}`
  return {
    title,
    body,
    emailSubject: `Tahti · ${title}`,
    emailText: `${title}\n${body}.\n\n${opts.revenueUrl}\n\nYou can turn these emails off in Settings → Notifications.`,
  }
}

export function membershipEndedCopy(locale: EmailLocale): { title: string; body: string } {
  if (locale === 'fi') {
    return {
      title: 'Tahti-jäsenyytesi on päättynyt',
      body: 'Tilisi on nyt ilmaisella tasolla. Uusi jäsenyys kohdassa Asetukset → Tili → Jäsenyys, niin saat jäsenominaisuudet takaisin.',
    }
  }
  return {
    title: 'Your Tahti membership has ended',
    body: 'Your account is on the Free plan now. Renew in Settings → Account → Membership to get your member features back.',
  }
}

export function membershipRenewalReminderEmail(
  locale: EmailLocale,
  opts: { displayName: string; expiresAt: Date; renewUrl: string },
): { subject: string; text: string; html: string } {
  const date = opts.expiresAt.toISOString().slice(0, 10)
  const name = escapeEmailHtml(opts.displayName)
  if (locale === 'fi') {
    const [y, m, d] = date.split('-')
    const fiDate = `${Number(d)}.${Number(m)}.${y}`
    return {
      subject: 'Tahti-jäsenyytesi uusitaan pian',
      text: [
        `Hei ${opts.displayName},`,
        '',
        `Tahti ry:n vuosijäsenyytesi on uusittava noin ${fiDate}.`,
        'Uusi se kohdassa Asetukset → Tili → Jäsenyys, niin häviötön lähetys ja jäsenedut jatkuvat:',
        opts.renewUrl,
        '',
        '— Tahti ry',
      ].join('\n'),
      html: `<p>Hei ${name},</p><p>Tahti ry:n vuosijäsenyytesi on uusittava noin <strong>${fiDate}</strong>.</p><p><a href="${opts.renewUrl}">Uusi jäsenyys</a>, niin häviötön lähetys ja jäsenedut jatkuvat.</p><p>— Tahti ry</p>`,
    }
  }
  return {
    subject: 'Your Tahti membership renews soon',
    text: [
      `Hi ${opts.displayName},`,
      '',
      `Your Tahti ry annual membership is due for renewal around ${date}.`,
      'Renew in Settings → Account → Membership to keep lossless broadcasting and member benefits:',
      opts.renewUrl,
      '',
      '— Tahti ry',
    ].join('\n'),
    html: `<p>Hi ${name},</p><p>Your Tahti ry annual membership is due for renewal around <strong>${date}</strong>.</p><p><a href="${opts.renewUrl}">Renew your membership</a> to keep lossless broadcasting and member benefits.</p><p>— Tahti ry</p>`,
  }
}
