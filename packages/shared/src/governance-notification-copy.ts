// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { EmailLocale } from './email-locale.js'

export type GovernanceNotice =
  | { kind: 'motion-opened'; title: string; closeAt: Date }
  | { kind: 'motion-result'; title: string; yes: number; no: number; abstain: number }
  | { kind: 'motion-seconded'; title: string }
  | { kind: 'motion-comment'; title: string }
  | { kind: 'motion-circulated'; title: string }
  | { kind: 'election-opened'; title: string; nominationsCloseAt: Date | null }
  | { kind: 'election-result'; title: string; elected: boolean }
  | { kind: 'discussion-reply'; title: string }
  | { kind: 'discussion-opened'; title: string }
  | { kind: 'discussion-closed'; title: string }
  | { kind: 'discussion-mention'; title: string }

function day(locale: EmailLocale, at: Date): string {
  if (locale === 'fi') return `${at.getUTCDate()}.${at.getUTCMonth() + 1}.${at.getUTCFullYear()}`
  return at.toISOString().slice(0, 10)
}

/** The bell title and body of a co-op notification in the member's language. */
export function governanceNoticeCopy(
  locale: EmailLocale,
  notice: GovernanceNotice,
): { title: string; body: string } {
  const fi = locale === 'fi'
  const name = `"${notice.title}"`
  switch (notice.kind) {
    case 'motion-opened':
      return fi
        ? {
            title: 'Esitys on avattu äänestykseen',
            body: `${name} on avoinna ${day(locale, notice.closeAt)} asti.`,
          }
        : {
            title: 'A motion is open for voting',
            body: `${name} is open until ${day(locale, notice.closeAt)}.`,
          }
    case 'motion-result':
      return fi
        ? {
            title: 'Esityksen äänestys päättyi',
            body: `${name}: ${notice.yes} jaa, ${notice.no} ei, ${notice.abstain} tyhjää.`,
          }
        : {
            title: 'Voting closed on a motion',
            body: `${name}: ${notice.yes} yes, ${notice.no} no, ${notice.abstain} abstained.`,
          }
    case 'motion-seconded':
      return fi
        ? { title: 'Esitystäsi kannatettiin', body: `Jäsen kannatti esitystä ${name}.` }
        : { title: 'Your motion was seconded', body: `A member seconded ${name}.` }
    case 'motion-comment':
      return fi
        ? { title: 'Uusi kommentti esitykseesi', body: `Jäsen kommentoi esitystä ${name}.` }
        : { title: 'New comment on your motion', body: `A member commented on ${name}.` }
    case 'motion-circulated':
      return fi
        ? {
            title: 'Esitysluonnos etsii kannatusta',
            body: `Lue ${name} ja kannata sitä, jos se pitäisi viedä äänestykseen.`,
          }
        : {
            title: 'A motion draft is looking for support',
            body: `Read ${name} and second it if it should go to a vote.`,
          }
    case 'election-opened': {
      const until = notice.nominationsCloseAt ? day(locale, notice.nominationsCloseAt) : null
      return fi
        ? {
            title: 'Hallituksen vaaliin voi asettua ehdolle',
            body: `Voit asettua ehdolle vaalissa ${name}${until ? ` ${until} asti` : ''}.`,
          }
        : {
            title: 'A board election takes nominations',
            body: `You can stand in ${name}${until ? ` until ${until}` : ''}.`,
          }
    }
    case 'election-result':
      if (notice.elected) {
        return fi
          ? { title: 'Sinut valittiin', body: `Kokous valitsi sinut vaalissa ${name}.` }
          : { title: 'You were elected', body: `The meeting elected you in ${name}.` }
      }
      return fi
        ? {
            title: 'Vaali, jossa olit ehdolla, on ratkennut',
            body: `Vaalin ${name} tulos on kirjattu.`,
          }
        : {
            title: 'An election you stood in is decided',
            body: `The result of ${name} is recorded.`,
          }
    case 'discussion-reply':
      return fi
        ? {
            title: 'Uusi vastaus seuraamassasi keskustelussa',
            body: `Joku vastasi keskusteluun ${name}.`,
          }
        : {
            title: 'New reply in a discussion you follow',
            body: `Someone replied to ${name}.`,
          }
    case 'discussion-opened':
      return fi
        ? { title: 'Hallitus avasi keskustelun', body: `Tule mukaan: ${name}.` }
        : { title: 'The board opened a discussion', body: `Join the conversation: ${name}.` }
    case 'discussion-closed':
      return fi
        ? {
            title: 'Seuraamasi keskustelu suljettiin',
            body: `${name} ei ota enää vastauksia.`,
          }
        : {
            title: 'A discussion you follow was closed',
            body: `${name} takes no more replies.`,
          }
    case 'discussion-mention':
      return fi
        ? { title: 'Sinut mainittiin keskustelussa', body: `Keskustelussa ${name}.` }
        : { title: 'You were mentioned in a discussion', body: `In ${name}.` }
  }
}
