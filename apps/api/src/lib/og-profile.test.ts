// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import { ogProfileContent, shortDescription } from './og-profile.js'

const base = {
  name: 'Aino & Co',
  url: 'https://aino.tahti.live',
  appUrl: 'https://tahti.live/',
  image: 'https://cdn.example/a.jpg',
  bio: 'Ambient from Turku.\n\nSecond <b>paragraph</b>.',
  fullBio: 'Started in 2009.',
  location: 'Turku, Finland',
  socialLinks: {
    spotify: 'https://open.spotify.com/artist/x',
    instagram: 'javascript:alert(1)',
    website: ' https://aino.example ',
  },
  tracks: [{ id: 'trk1', title: 'Fog', genre: 'Ambient' }],
  releases: [
    {
      title: 'Coast',
      smartLinkSlug: 'coast-aino',
      releaseDate: new Date('2025-05-01'),
      genre: 'Drone',
    },
  ],
  events: [
    {
      title: 'Night set',
      startAt: new Date('2027-01-10T19:00:00Z'),
      venue: { name: 'Kuudes Linja', city: 'Helsinki' },
    },
  ],
}

describe('ogProfileContent', () => {
  it('puts the whole biography, links, releases, tracks and shows in the body', () => {
    const { bodyHtml } = ogProfileContent(base)
    expect(bodyHtml).toContain('<h1>Aino &amp; Co</h1>')
    expect(bodyHtml).toContain('<p>Second &lt;b&gt;paragraph&lt;/b&gt;.</p>')
    expect(bodyHtml).toContain('<p>Started in 2009.</p>')
    expect(bodyHtml).toContain('Based in Turku, Finland')
    expect(bodyHtml).toContain('<a href="https://open.spotify.com/artist/x" rel="me">Spotify</a>')
    expect(bodyHtml).not.toContain('javascript:')
    expect(bodyHtml).toContain('<a href="https://tahti.live/r/coast-aino">Coast</a> (2025)')
    expect(bodyHtml).toContain('<a href="https://tahti.live/t/trk1">Fog</a>')
    expect(bodyHtml).toContain(
      'Night set, <time datetime="2027-01-10T19:00:00.000Z">2027-01-10</time>, Kuudes Linja, Helsinki',
    )
  })

  it('describes the artist for search engines in schema.org terms', () => {
    const { jsonLd } = ogProfileContent(base)
    expect(jsonLd).toMatchObject({
      '@type': 'MusicGroup',
      description: 'Ambient from Turku.',
      genre: ['Ambient', 'Drone'],
      sameAs: ['https://aino.example', 'https://open.spotify.com/artist/x'],
      foundingLocation: { '@type': 'Place', name: 'Turku, Finland' },
      track: [{ '@type': 'MusicRecording', name: 'Fog', url: 'https://tahti.live/t/trk1' }],
      album: [{ '@type': 'MusicAlbum', name: 'Coast', datePublished: '2025-05-01' }],
      event: [{ '@type': 'MusicEvent', location: { name: 'Kuudes Linja', address: 'Helsinki' } }],
    })
  })

  it('leaves out empty parts', () => {
    const { bodyHtml, jsonLd } = ogProfileContent({
      ...base,
      bio: null,
      fullBio: null,
      location: null,
      socialLinks: null,
      tracks: [],
      releases: [],
      events: [],
    })
    expect(bodyHtml).toBe('<h1>Aino &amp; Co</h1>')
    expect(Object.keys(jsonLd).sort()).toEqual(['@context', '@type', 'image', 'name', 'url'])
  })
})

describe('shortDescription', () => {
  it('keeps short text and cuts long text at a word', () => {
    expect(shortDescription('Short  bio.\n')).toBe('Short bio.')
    const long = `${'word '.repeat(60)}end`
    const cut = shortDescription(long)
    expect(cut.length).toBeLessThanOrEqual(160)
    expect(cut.endsWith('word…')).toBe(true)
  })
})
