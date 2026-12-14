// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import {
  EMAIL_SIGN_OFF,
  emailGreeting,
  escapeEmailHtml,
  resolveEmailLocale,
  type EmailLocale,
} from './email-locale.js'

export type SecurityNotice =
  | {
      kind: 'new-sign-in'
      deviceLabel: string
      countryCode?: string | null
      city?: string | null
    }
  | { kind: 'password-reset' }
  | { kind: 'password-changed' }
  | { kind: 'password-added' }
  | { kind: 'api-token-created'; name: string; tokenPrefix: string; scopes: string[] }
  | { kind: 'email-change-requested'; newEmail: string }
  | { kind: 'email-changed'; newEmail: string }
  | { kind: 'totp-enabled' }
  | { kind: 'totp-disabled' }
  | { kind: 'payout-account-created' }
  | { kind: 'payouts-enabled' }
  | { kind: 'payouts-paused' }
  | { kind: 'payout-bank-changed' }

export type SecurityNoticeCopy = { subject: string; what: string }

/** "Helsinki, Finland" / "Helsinki, Suomi"; null when the country is unknown. */
export function signInPlaceLabel(
  locale: EmailLocale,
  countryCode: string | null | undefined,
  city: string | null | undefined,
): string | null {
  if (!countryCode) return null
  let country = countryCode
  try {
    country = new Intl.DisplayNames([locale], { type: 'region' }).of(countryCode) ?? countryCode
  } catch {
    country = countryCode
  }
  return city ? `${city}, ${country}` : country
}

export function securityNoticeCopy(
  locale: EmailLocale,
  notice: SecurityNotice,
): SecurityNoticeCopy {
  const fi = locale === 'fi'
  switch (notice.kind) {
    case 'new-sign-in': {
      const place = signInPlaceLabel(locale, notice.countryCode, notice.city)
      return fi
        ? {
            subject: 'Uusi kirjautuminen Tahti-tilillesi',
            what: `Tahti-tilillesi kirjauduttiin juuri laitteelta, jota se ei ole ennen käyttänyt: ${notice.deviceLabel}${place ? ` (${place})` : ''}. Voit kirjata muut laitteet ulos kohdassa Asetukset → Tili → Laitteet.`,
          }
        : {
            subject: 'New sign-in to your Tahti account',
            what: `Your Tahti account was just signed in to from a device it hasn't used before: ${notice.deviceLabel}${place ? `, in ${place}` : ''}. You can sign other devices out in Settings → Account → Devices.`,
          }
    }
    case 'password-reset':
      return fi
        ? {
            subject: 'Tahti-salasanasi nollattiin',
            what: 'Tahti-tilisi salasana nollattiin juuri sähköpostiin lähetetyn linkin kautta, ja kaikki muut laitteet kirjattiin ulos.',
          }
        : {
            subject: 'Your Tahti password was reset',
            what: 'The password on your Tahti account was just reset from an emailed link, and all other devices were signed out.',
          }
    case 'password-changed':
      return fi
        ? {
            subject: 'Tahti-salasanasi vaihdettiin',
            what: 'Tahti-tilisi salasana vaihdettiin juuri, ja muut laitteesi kirjattiin ulos.',
          }
        : {
            subject: 'Your Tahti password was changed',
            what: 'The password on your Tahti account was just changed, and your other devices were signed out.',
          }
    case 'password-added':
      return fi
        ? {
            subject: 'Tahti-tilillesi lisättiin salasana',
            what: 'Tahti-tilillesi lisättiin juuri salasana. Voit nyt kirjautua myös sähköpostiosoitteellasi ja tällä salasanalla.',
          }
        : {
            subject: 'A password was added to your Tahti account',
            what: 'A password was just added to your Tahti account. You can now also sign in with your email address and this password.',
          }
    case 'api-token-created': {
      const scopes = notice.scopes.join(' + ')
      return fi
        ? {
            subject: 'Tahti-tilillesi luotiin uusi API-avain',
            what: `Tahti-tilillesi luotiin juuri API-avain ”${notice.name}” (${notice.tokenPrefix}…, oikeudet: ${scopes}). Voit poistaa sen kohdassa Asetukset → Tili → API-avaimet.`,
          }
        : {
            subject: 'A new API token was created on your Tahti account',
            what: `An API token named "${notice.name}" (${notice.tokenPrefix}…, ${scopes} access) was just created on your Tahti account. You can revoke it in Settings → Account → API tokens.`,
          }
    }
    case 'email-change-requested':
      return fi
        ? {
            subject: 'Tahti-sähköpostiosoitettasi pyydettiin vaihtamaan',
            what: `Osoitteeseen ${notice.newEmail} lähetettiin juuri linkki, jolla Tahti-tilisi siirretään siihen. Mikään ei muutu ennen kuin linkki avataan. Voit perua vaihdon kohdassa Asetukset → Tili → Salasana ja sähköposti.`,
          }
        : {
            subject: 'Someone asked to change your Tahti email address',
            what: `A link to move your Tahti account to ${notice.newEmail} was just sent there. Nothing changes until it is opened; you can cancel it in Settings → Account → Password & email.`,
          }
    case 'email-changed':
      return fi
        ? {
            subject: 'Tahti-sähköpostiosoitteesi vaihdettiin',
            what: `Tahti-tilisi käyttää nyt osoitetta ${notice.newEmail}. Tahdin viestit menevät tästä lähtien sinne.`,
          }
        : {
            subject: 'Your Tahti email address was changed',
            what: `Your Tahti account now uses ${notice.newEmail}. Emails from Tahti go there from now on.`,
          }
    case 'totp-enabled':
      return fi
        ? {
            subject: 'Kaksivaiheinen tunnistus on päällä Tahti-tililläsi',
            what: 'Tahti-tilisi kaksivaiheinen tunnistus otettiin juuri käyttöön. Pidä varakoodit tallessa turvallisessa paikassa.',
          }
        : {
            subject: 'Two-step sign-in is on for your Tahti account',
            what: 'Two-step sign-in was just turned on for your Tahti account. Keep your backup codes somewhere safe.',
          }
    case 'totp-disabled':
      return fi
        ? {
            subject: 'Kaksivaiheinen tunnistus on pois päältä Tahti-tililläsi',
            what: 'Tahti-tilisi kaksivaiheinen tunnistus poistettiin juuri käytöstä. Kirjautumiseen riittää nyt pelkkä salasana.',
          }
        : {
            subject: 'Two-step sign-in is off for your Tahti account',
            what: 'Two-step sign-in was just turned off for your Tahti account. Signing in now needs only your password.',
          }
    case 'payout-account-created':
      return fi
        ? {
            subject: 'Tahti-tilillesi aloitettiin maksutilin liittäminen',
            what: 'Tahti-tilillesi luotiin juuri Stripe-maksutili, jolle fanitukien ja ostosten tulot maksetaan. Tilin tiedot täytetään Stripen sivulla.',
          }
        : {
            subject: 'A payout account was started on your Tahti account',
            what: 'A Stripe payout account, where fan support and sales are paid out, was just created for your Tahti account. Its details are filled in on Stripe.',
          }
    case 'payouts-enabled':
      return fi
        ? {
            subject: 'Maksut ovat päällä Tahti-tililläsi',
            what: 'Stripe hyväksyi juuri Tahti-tilisi maksutilin, joten fanituet ja ostokset maksetaan nyt sille.',
          }
        : {
            subject: 'Payouts are on for your Tahti account',
            what: 'Stripe just approved the payout account on your Tahti account, so fan support and sales are now paid out to it.',
          }
    case 'payouts-paused':
      return fi
        ? {
            subject: 'Tahti-tilisi maksut on keskeytetty',
            what: 'Stripe keskeytti juuri Tahti-tilisi maksutilin. Uusia fanitukia ja ostoksia ei voi maksaa ennen kuin Stripe pyytämät tiedot on täydennetty kohdassa Studio → Fanit → Tulot.',
          }
        : {
            subject: 'Payouts are paused on your Tahti account',
            what: 'Stripe just paused the payout account on your Tahti account. New fan support and sales cannot be paid until the details Stripe asks for are filled in under Studio → Fans → Earnings.',
          }
    case 'payout-bank-changed':
      return fi
        ? {
            subject: 'Tahti-maksutilisi pankkitili vaihtui',
            what: 'Tahti-tilisi maksutilin pankkitili lisättiin tai vaihdettiin juuri Stripessä. Tulot maksetaan tästä lähtien sille.',
          }
        : {
            subject: 'The bank account for your Tahti payouts changed',
            what: 'The bank account on your Tahti payout account was just added or changed on Stripe. Earnings are paid there from now on.',
          }
  }
}

/** Subject and body line for a security notice in the language of `User.uiLocale`. */
export function securityNotice(
  uiLocale: string | null | undefined,
  notice: SecurityNotice,
): SecurityNoticeCopy & { locale: EmailLocale } {
  const locale = resolveEmailLocale(uiLocale)
  return { ...securityNoticeCopy(locale, notice), locale }
}

/** The body around a security notice's `what`, with where to go if it wasn't them. */
export function securityNoticeText(
  locale: EmailLocale,
  opts: { displayName: string; what: string; supportInbox: string },
): string {
  const ifNotYou =
    locale === 'fi'
      ? `Jos tämä et ollut sinä, nollaa salasanasi heti ja kirjoita osoitteeseen ${opts.supportInbox}.`
      : `If this wasn't you, reset your password straight away and write to ${opts.supportInbox}.`
  return [
    emailGreeting(locale, opts.displayName),
    '',
    opts.what,
    '',
    ifNotYou,
    '',
    EMAIL_SIGN_OFF,
  ].join('\n')
}

export type EmailContent = { subject: string; text: string; html?: string }

export function passwordResetEmail(
  locale: EmailLocale,
  opts: { displayName: string; resetUrl: string },
): EmailContent {
  const name = opts.displayName
  if (locale === 'fi') {
    return {
      subject: 'Nollaa Tahti-salasanasi',
      text: [
        emailGreeting('fi', name),
        '',
        'Saimme pyynnön nollata Tahti-salasanasi. Valitse uusi salasana alla olevasta linkistä:',
        '',
        opts.resetUrl,
        '',
        'Linkki vanhenee tunnin kuluttua. Jos et pyytänyt tätä, voit jättää viestin huomiotta.',
        '',
        EMAIL_SIGN_OFF,
      ].join('\n'),
      html: `
      <p>${escapeEmailHtml(emailGreeting('fi', name))}</p>
      <p>Saimme pyynnön nollata Tahti-salasanasi. Valitse uusi salasana alla olevasta linkistä:</p>
      <p><a href="${opts.resetUrl}">Nollaa salasana</a></p>
      <p>Linkki vanhenee tunnin kuluttua. Jos et pyytänyt tätä, voit jättää viestin huomiotta.</p>
      <p>${EMAIL_SIGN_OFF}</p>
    `,
    }
  }
  return {
    subject: 'Reset your Tahti password',
    text: [
      emailGreeting('en', name),
      '',
      'We received a request to reset your Tahti password. Click the link below to choose a new one:',
      '',
      opts.resetUrl,
      '',
      "This link expires in 1 hour. If you didn't request this, you can ignore this email.",
      '',
      EMAIL_SIGN_OFF,
    ].join('\n'),
    html: `
      <p>${escapeEmailHtml(emailGreeting('en', name))}</p>
      <p>We received a request to reset your Tahti password. Click below to choose a new one:</p>
      <p><a href="${opts.resetUrl}">Reset your password</a></p>
      <p>This link expires in 1 hour. If you didn't request this, you can ignore this email.</p>
      <p>${EMAIL_SIGN_OFF}</p>
    `,
  }
}

/** The link that confirms a new account address; it goes to that address. */
export function emailChangeLinkEmail(
  locale: EmailLocale,
  opts: { displayName: string; confirmUrl: string },
): EmailContent {
  if (locale === 'fi') {
    return {
      subject: 'Vahvista uusi Tahti-sähköpostiosoitteesi',
      text: [
        emailGreeting('fi', opts.displayName),
        '',
        'Avaa tämä linkki, niin Tahti-tilisi alkaa käyttää tätä osoitetta:',
        opts.confirmUrl,
        '',
        'Linkki vanhenee 24 tunnin kuluttua. Siihen asti tilisi käyttää nykyistä osoitettaan. Jos et pyytänyt tätä, jätä viesti huomiotta.',
        '',
        EMAIL_SIGN_OFF,
      ].join('\n'),
    }
  }
  return {
    subject: 'Confirm your new Tahti email address',
    text: [
      emailGreeting('en', opts.displayName),
      '',
      'Open this link to use this address for your Tahti account:',
      opts.confirmUrl,
      '',
      'The link expires in 24 hours. Until then your account keeps its current address. If you did not ask for this, ignore this email.',
      '',
      EMAIL_SIGN_OFF,
    ].join('\n'),
  }
}

/** The link a new account opens to verify its address. */
export function verifyEmailEmail(
  locale: EmailLocale,
  opts: { displayName: string; verifyUrl: string },
): EmailContent {
  const name = escapeEmailHtml(opts.displayName)
  if (locale === 'fi') {
    return {
      subject: 'Vahvista Tahti-sähköpostiosoitteesi',
      text: [
        emailGreeting('fi', opts.displayName),
        '',
        'Vahvista sähköpostiosoitteesi avaamalla tämä linkki:',
        '',
        opts.verifyUrl,
        '',
        'Linkki vanhenee 24 tunnin kuluttua.',
        '',
        EMAIL_SIGN_OFF,
      ].join('\n'),
      html: `
      <p>Hei ${name},</p>
      <p>Vahvista sähköpostiosoitteesi:</p>
      <p><a href="${opts.verifyUrl}">Vahvista sähköpostiosoite</a></p>
      <p>Linkki vanhenee 24 tunnin kuluttua.</p>
      <p>${EMAIL_SIGN_OFF}</p>
    `,
    }
  }
  return {
    subject: 'Verify your Tahti email address',
    text: [
      emailGreeting('en', opts.displayName),
      '',
      'Please verify your email address by clicking the link below:',
      '',
      opts.verifyUrl,
      '',
      'This link expires in 24 hours.',
      '',
      EMAIL_SIGN_OFF,
    ].join('\n'),
    html: `
      <p>Hi ${name},</p>
      <p>Please verify your email address:</p>
      <p><a href="${opts.verifyUrl}">Verify email address</a></p>
      <p>This link expires in 24 hours.</p>
      <p>${EMAIL_SIGN_OFF}</p>
    `,
  }
}

/** The board suspended the account; it cannot sign in until lifted. */
export function accountSuspendedEmail(
  locale: EmailLocale,
  opts: { displayName: string; reason: string; supportInbox: string },
): EmailContent {
  const name = escapeEmailHtml(opts.displayName)
  const reason = escapeEmailHtml(opts.reason)
  if (locale === 'fi') {
    return {
      subject: 'Tahti-tilisi on jäädytetty',
      text: [
        emailGreeting('fi', opts.displayName),
        '',
        'Tahdin hallitus on jäädyttänyt tilisi. Et voi kirjautua sisään jäädytyksen aikana.',
        '',
        `Syy: ${opts.reason}`,
        '',
        `Jos tämä on mielestäsi virhe, vastaa tähän viestiin tai kirjoita osoitteeseen ${opts.supportInbox}.`,
        '',
        EMAIL_SIGN_OFF,
      ].join('\n'),
      html: `
      <p>Hei ${name},</p>
      <p>Tahdin hallitus on jäädyttänyt tilisi. Et voi kirjautua sisään jäädytyksen aikana.</p>
      <p>Syy: ${reason}</p>
      <p>Jos tämä on mielestäsi virhe, vastaa tähän viestiin tai kirjoita osoitteeseen ${opts.supportInbox}.</p>
      <p>${EMAIL_SIGN_OFF}</p>
    `,
    }
  }
  return {
    subject: 'Your Tahti account has been suspended',
    text: [
      emailGreeting('en', opts.displayName),
      '',
      'The Tahti board has suspended your account. You cannot sign in while it is suspended.',
      '',
      `Reason: ${opts.reason}`,
      '',
      `If you think this is a mistake, reply to this email or write to ${opts.supportInbox}.`,
      '',
      EMAIL_SIGN_OFF,
    ].join('\n'),
    html: `
      <p>Hi ${name},</p>
      <p>The Tahti board has suspended your account. You cannot sign in while it is suspended.</p>
      <p>Reason: ${reason}</p>
      <p>If you think this is a mistake, reply to this email or write to ${opts.supportInbox}.</p>
      <p>${EMAIL_SIGN_OFF}</p>
    `,
  }
}

/** The board lifted a suspension: the account can sign in again. */
export function accountReinstatedEmail(
  locale: EmailLocale,
  opts: { displayName: string; signInUrl: string },
): EmailContent {
  const name = escapeEmailHtml(opts.displayName)
  if (locale === 'fi') {
    return {
      subject: 'Tahti-tilisi on taas käytössä',
      text: [
        emailGreeting('fi', opts.displayName),
        '',
        'Tahdin hallitus on poistanut tilisi jäädytyksen. Voit kirjautua taas sisään:',
        opts.signInUrl,
        '',
        EMAIL_SIGN_OFF,
      ].join('\n'),
      html: `
      <p>Hei ${name},</p>
      <p>Tahdin hallitus on poistanut tilisi jäädytyksen. <a href="${opts.signInUrl}">Kirjaudu taas sisään</a>.</p>
      <p>${EMAIL_SIGN_OFF}</p>
    `,
    }
  }
  return {
    subject: 'Your Tahti account is active again',
    text: [
      emailGreeting('en', opts.displayName),
      '',
      'The Tahti board has lifted the suspension on your account. You can sign in again:',
      opts.signInUrl,
      '',
      EMAIL_SIGN_OFF,
    ].join('\n'),
    html: `
      <p>Hi ${name},</p>
      <p>The Tahti board has lifted the suspension on your account. <a href="${opts.signInUrl}">Sign in again</a>.</p>
      <p>${EMAIL_SIGN_OFF}</p>
    `,
  }
}

const MEETING_TYPE_NAMES: Record<EmailLocale, Record<string, string>> = {
  en: {
    GENERAL: 'general meeting',
    EXTRAORDINARY_GENERAL: 'extraordinary general meeting',
    BOARD: 'board meeting',
  },
  fi: {
    GENERAL: 'yhdistyksen kokous',
    EXTRAORDINARY_GENERAL: 'ylimääräinen yhdistyksen kokous',
    BOARD: 'hallituksen kokous',
  },
}

/** "Mon 12 Jan 2027, 18:00 (Helsinki time)" / "ma 12.1.2027 klo 18.00 (Suomen aikaa)". */
export function meetingTimeLabel(locale: EmailLocale, at: Date): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat(locale === 'fi' ? 'fi-FI' : 'en-GB', {
      timeZone: 'Europe/Helsinki',
      weekday: 'short',
      day: 'numeric',
      month: locale === 'fi' ? 'numeric' : 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  )
  return locale === 'fi'
    ? `${parts.weekday} ${parts.day}.${parts.month}.${parts.year} klo ${parts.hour}.${parts.minute} (Suomen aikaa)`
    : `${parts.weekday} ${parts.day} ${parts.month} ${parts.year}, ${parts.hour}:${parts.minute} (Helsinki time)`
}

/** Notice of an upcoming association meeting to each member. */
export function governanceMeetingNoticeEmail(
  locale: EmailLocale,
  opts: {
    displayName: string
    meetingTitle: string
    meetingType: string
    scheduledAt: Date | null
    location: string | null
    remoteUrl: string | null
    agendaItems: Array<{ position: number; title: string }>
  },
): EmailContent {
  const fi = locale === 'fi'
  const tbc = fi ? 'vahvistetaan myöhemmin' : 'to be confirmed'
  const kind = MEETING_TYPE_NAMES[locale][opts.meetingType] ?? opts.meetingType
  const when = opts.scheduledAt ? meetingTimeLabel(locale, opts.scheduledAt) : tbc
  const where = [opts.location, opts.remoteUrl].filter(Boolean).join(' / ') || tbc
  const agenda = opts.agendaItems
  const intro = fi
    ? `Kutsu Tahti ry:n tulevaan kokoukseen: ${opts.meetingTitle} (${kind}).`
    : `You are being notified of an upcoming Tahti ry meeting: ${opts.meetingTitle} (${kind}).`
  const whenLabel = fi ? 'Aika' : 'When'
  const whereLabel = fi ? 'Paikka' : 'Where'
  const agendaLabel = fi ? 'Esityslista' : 'Agenda'
  const text = [
    emailGreeting(locale, opts.displayName),
    '',
    intro,
    '',
    `${whenLabel}: ${when}`,
    `${whereLabel}: ${where}`,
    ...(agenda.length > 0
      ? ['', `${agendaLabel}:`, ...agenda.map((item) => `${item.position}. ${item.title}`)]
      : []),
    '',
    EMAIL_SIGN_OFF,
  ].join('\n')
  const agendaHtml =
    agenda.length > 0
      ? `<p>${agendaLabel}:</p><ol>${agenda.map((item) => `<li>${escapeEmailHtml(item.title)}</li>`).join('')}</ol>`
      : ''
  return {
    subject: fi ? `Kokouskutsu: ${opts.meetingTitle}` : `Meeting notice: ${opts.meetingTitle}`,
    text,
    html: `
      <p>${escapeEmailHtml(emailGreeting(locale, opts.displayName))}</p>
      <p>${escapeEmailHtml(intro)}</p>
      <p>${whenLabel}: ${escapeEmailHtml(when)}</p>
      <p>${whereLabel}: ${escapeEmailHtml(where)}</p>
      ${agendaHtml}
      <p>${EMAIL_SIGN_OFF}</p>
    `,
  }
}

export function betaApprovedEmail(
  locale: EmailLocale,
  opts: { displayName: string; setupUrl: string },
): EmailContent {
  const fi = locale === 'fi'
  const intro = fi
    ? 'Hakemuksesi Tahdin yksityiseen betaan on hyväksytty.'
    : 'Your application for the Tahti private beta has been approved.'
  const action = fi
    ? 'Luo salasanasi ja kirjaudu sisään tästä:'
    : 'Create your password and sign in here:'
  const linkText = fi ? 'Luo salasana ja kirjaudu sisään' : 'Create your password and sign in'
  const expiry = fi ? 'Linkki vanhenee 7 päivän kuluttua.' : 'This link expires in 7 days.'
  return {
    subject: fi
      ? 'Tahti-betakutsusi – luo salasanasi'
      : 'Your Tahti beta invite — create your password',
    text: [
      emailGreeting(locale, opts.displayName),
      '',
      intro,
      '',
      action,
      opts.setupUrl,
      '',
      expiry,
      '',
      EMAIL_SIGN_OFF,
    ].join('\n'),
    html: `
      <p>${escapeEmailHtml(emailGreeting(locale, opts.displayName))}</p>
      <p>${intro}</p>
      <p><a href="${opts.setupUrl}">${linkText}</a></p>
      <p>${expiry}</p>
      <p>${EMAIL_SIGN_OFF}</p>
    `,
  }
}
