// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

/** Linked Events (YSO) concepts for babies, toddlers, children, families and
 * playgrounds: the city tags its playpark and family-house programme with
 * "musiikki" too, which would otherwise flood the listings. */
const FAMILY_KEYWORDS = new Set([
  'yso:p4354',
  'yso:p13050',
  'yso:p4363',
  'yso:p15937',
  'yso:p20513',
  'yso:p8105',
  'yso:p316',
  'yso:p8664',
  'yso:p9625',
  'yso:p21816',
])

/** Sing-alongs, karaoke and hobby music: community programme, not gigs. */
const COMMUNITY_KEYWORDS = new Set(['yso:p15198', 'yso:p16603', 'yso:p30071'])

const FAMILY_TITLE =
  /(?<![\p{L}])(?:lasten|lapsille|lapsi|lapse|vauva|taapero|pikkulaps|perheaamu|perheille|perhekonsertti|perhehetki|perhekahvila|perhetupa|muskari|loru|laululeik|leikki|satuhetki|satutunti|nukketeat|musamaanantai|kids|baby|babies|children|for families|family (?:concert|show|day|friendly)|barn(?:en|konsert|teater|kalas)|familjer)/iu

const FAMILY_DESCRIPTION =
  /(?<![\p{L}])(?:vauva|taapero|lapsiperhe|pikkulaps|päiväkoti-ikäis|alle \d+(?:-| )?vuotia|babies|toddlers)/iu

const FAMILY_PLACE =
  /(?<![\p{L}])(?:leikkipuisto|perhetalo|perhekeskus|päiväkoti|neuvola|lastenkirjasto|ala-aste|yläaste|peruskoulu|esikoulu|lekpark)/iu

const CARE_HOME_PLACE =
  /(?:palvelukeskus|seniorikeskus|palvelutalo|senioritalo|hoivakoti|vanhainkoti|serviceh|vårdhem)/iu

const COMMUNITY_TITLE =
  /(?<![\p{L}])(?:yhteislaul|karaoke|laulupiiri|laulukahvila|tanssiliikunta|jumppa|luetaan yhdessä|työpaja|workshop|kurssi|joulutori|joulumarkkina|markkina)/iu

export interface ImportCandidate {
  title: string
  description?: string | null
  place?: string | null
  keywordIds?: string[]
}

export type ImportClutterReason = 'family' | 'care-home' | 'community'

/** Why an event is not a music listing for Tahti's audience, or null when it
 * should be kept. Matches Linked Events keywords when present and falls back
 * to the title, place and text, so rows imported before the filter existed can
 * be judged too. */
export function importClutterReason(event: ImportCandidate): ImportClutterReason | null {
  const keywords = event.keywordIds ?? []
  const title = event.title ?? ''
  const place = event.place ?? ''
  const description = event.description ?? ''
  if (
    keywords.some((id) => FAMILY_KEYWORDS.has(id)) ||
    FAMILY_TITLE.test(title) ||
    FAMILY_PLACE.test(place) ||
    FAMILY_DESCRIPTION.test(description.slice(0, 400))
  ) {
    return 'family'
  }
  if (CARE_HOME_PLACE.test(place)) return 'care-home'
  if (keywords.some((id) => COMMUNITY_KEYWORDS.has(id)) || COMMUNITY_TITLE.test(title)) {
    return 'community'
  }
  return null
}
