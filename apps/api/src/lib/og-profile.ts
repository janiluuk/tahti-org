// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { socialLinksForLinkPage } from '@tahti/shared'

export type OgProfileData = {
  name: string
  url: string
  appUrl: string
  image: string | null
  bio: string | null
  fullBio: string | null
  location: string | null
  socialLinks: unknown
  tracks: Array<{ id: string; title: string; genre: string | null }>
  releases: Array<{
    title: string
    smartLinkSlug: string
    releaseDate: Date
    genre: string | null
  }>
  events: Array<{
    title: string
    startAt: Date
    venue: { name: string; city: string | null } | null
  }>
}

const DESCRIPTION_MAX = 160

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** A search-result length summary, cut at a word. */
export function shortDescription(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= DESCRIPTION_MAX) return flat
  const cut = flat.slice(0, DESCRIPTION_MAX - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > 80 ? cut.slice(0, space) : cut).replace(/[,.;:]$/, '')}…`
}

function paragraphs(text: string | null): string[] {
  return (text ?? '')
    .split(/\n\s*\n/)
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch {
    return false
  }
}

function eventPlace(venue: OgProfileData['events'][number]['venue']): string | null {
  if (!venue) return null
  return [venue.name, venue.city].filter(Boolean).join(', ')
}

/** Everything a crawler that does not run the app should read about an
 * artist: biography, where they are from, their links, tracks, releases
 * and upcoming shows, as plain HTML plus schema.org JSON-LD. */
export function ogProfileContent(data: OgProfileData): {
  bodyHtml: string
  jsonLd: Record<string, unknown>
} {
  const base = data.appUrl.replace(/\/$/, '')
  const links = socialLinksForLinkPage(data.socialLinks).filter((link) => isHttpUrl(link.url))
  const trackUrl = (id: string) => `${base}/t/${encodeURIComponent(id)}`
  const releaseUrl = (slug: string) => `${base}/r/${encodeURIComponent(slug)}`
  const genres = [
    ...new Set(
      [...data.tracks.map((t) => t.genre), ...data.releases.map((r) => r.genre)]
        .map((g) => g?.trim())
        .filter((g): g is string => Boolean(g)),
    ),
  ].slice(0, 5)

  const html: string[] = [`<h1>${escapeHtml(data.name)}</h1>`]
  for (const part of [...paragraphs(data.bio), ...paragraphs(data.fullBio)]) {
    html.push(`<p>${escapeHtml(part)}</p>`)
  }
  if (data.location) html.push(`<p>Based in ${escapeHtml(data.location)}</p>`)
  if (genres.length > 0) html.push(`<p>Genres: ${escapeHtml(genres.join(', '))}</p>`)
  if (links.length > 0) {
    html.push('<h2>Links</h2>', '<ul>')
    for (const link of links) {
      html.push(`<li><a href="${escapeHtml(link.url)}" rel="me">${escapeHtml(link.label)}</a></li>`)
    }
    html.push('</ul>')
  }
  if (data.releases.length > 0) {
    html.push('<h2>Releases</h2>', '<ul>')
    for (const release of data.releases) {
      html.push(
        `<li><a href="${escapeHtml(releaseUrl(release.smartLinkSlug))}">${escapeHtml(release.title)}</a> (${release.releaseDate.getUTCFullYear()})</li>`,
      )
    }
    html.push('</ul>')
  }
  if (data.tracks.length > 0) {
    html.push('<h2>Tracks</h2>', '<ul>')
    for (const track of data.tracks) {
      html.push(
        `<li><a href="${escapeHtml(trackUrl(track.id))}">${escapeHtml(track.title)}</a></li>`,
      )
    }
    html.push('</ul>')
  }
  if (data.events.length > 0) {
    html.push('<h2>Upcoming shows</h2>', '<ul>')
    for (const event of data.events) {
      const place = eventPlace(event.venue)
      html.push(
        `<li>${escapeHtml(event.title)}, <time datetime="${event.startAt.toISOString()}">${event.startAt.toISOString().slice(0, 10)}</time>${place ? `, ${escapeHtml(place)}` : ''}</li>`,
      )
    }
    html.push('</ul>')
  }

  const description = paragraphs(data.bio)[0] ?? paragraphs(data.fullBio)[0] ?? null
  const jsonLd: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'MusicGroup',
    name: data.name,
    url: data.url,
    ...(description ? { description } : {}),
    ...(data.image ? { image: data.image } : {}),
    ...(genres.length > 0 ? { genre: genres } : {}),
    ...(links.length > 0 ? { sameAs: links.map((link) => link.url) } : {}),
    ...(data.location ? { foundingLocation: { '@type': 'Place', name: data.location } } : {}),
    ...(data.tracks.length > 0
      ? {
          track: data.tracks.map((track) => ({
            '@type': 'MusicRecording',
            name: track.title,
            url: trackUrl(track.id),
          })),
        }
      : {}),
    ...(data.releases.length > 0
      ? {
          album: data.releases.map((release) => ({
            '@type': 'MusicAlbum',
            name: release.title,
            url: releaseUrl(release.smartLinkSlug),
            datePublished: release.releaseDate.toISOString().slice(0, 10),
          })),
        }
      : {}),
    ...(data.events.length > 0
      ? {
          event: data.events.map((event) => ({
            '@type': 'MusicEvent',
            name: event.title,
            startDate: event.startAt.toISOString(),
            ...(event.venue
              ? {
                  location: {
                    '@type': 'Place',
                    name: event.venue.name,
                    ...(event.venue.city ? { address: event.venue.city } : {}),
                  },
                }
              : {}),
          })),
        }
      : {}),
  }
  return { bodyHtml: html.join('\n    '), jsonLd }
}
