// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, vi } from 'vitest'
import {
  createHearthisClient,
  parseHearthisUsername,
  parseHearthisSetPermalink,
  hearthisTrackArtworkUrl,
  loginToHearthis,
  uploadTrackToHearthis,
  HearthisLoginError,
  HearthisPremiumRequiredError,
} from './index.js'

const SAMPLE_TRACK = {
  id: '14624101',
  title: 'Credo',
  permalink: 'credo',
  permalink_url: 'https://hearthis.at/candana-dj/credo/',
  uri: 'https://api-v2.hearthis.at/candana-dj/credo/',
  duration: '4015',
  genre: 'Techno',
  downloadable: '1',
  created_at: '2026-08-12 12:18:43',
  release_date: '2026-08-12 12:18:43',
  artwork_url: 'https://img.hearthis.at/artwork.jpg',
  user: {
    id: '10464002',
    permalink: 'candana-dj',
    username: 'Carlos Andana',
    uri: 'https://api-v2.hearthis.at/candana-dj/',
    permalink_url: 'https://hearthis.at/candana-dj/',
  },
  stream_url: 'https://hearthis.app/candana-dj/credo/listen/?s=XPS',
}

function mockFetch(status: number, body: unknown) {
  return vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  })
}

describe('@tahti/hearthis client', () => {
  it('lists categories with different data (array of category objects)', async () => {
    const fetchMock = mockFetch(200, [
      { id: 'techno', name: 'Techno', url: 'https://hearthis.at/categories/techno/', api_url: 'x' },
    ])
    const client = createHearthisClient({ fetch: fetchMock })
    const categories = await client.listCategories()
    expect(categories).toHaveLength(1)
    expect(categories[0]?.name).toBe('Techno')
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/categories/'))
  })

  it('fetches the feed with query params forwarded', async () => {
    const fetchMock = mockFetch(200, [SAMPLE_TRACK])
    const client = createHearthisClient({ fetch: fetchMock })
    const tracks = await client.getFeed({ count: 5, type: 'popular', category: 'techno' })
    expect(tracks[0]?.title).toBe('Credo')
    const calledUrl = fetchMock.mock.calls[0]?.[0] as string
    expect(calledUrl).toContain('/feed/')
    expect(calledUrl).toContain('count=5')
    expect(calledUrl).toContain('type=popular')
    expect(calledUrl).toContain('category=techno')
  })

  it('fetches a user profile (single object, not an array)', async () => {
    const fetchMock = mockFetch(200, {
      id: '10464002',
      permalink: 'candana-dj',
      username: 'Carlos Andana',
      uri: 'x',
      permalink_url: 'https://hearthis.at/candana-dj/',
      track_count: '55',
    })
    const client = createHearthisClient({ fetch: fetchMock })
    const user = await client.getUser('candana-dj')
    expect(user.track_count).toBe('55')
  })

  it('fetches a single track by user+track permalink', async () => {
    const fetchMock = mockFetch(200, SAMPLE_TRACK)
    const client = createHearthisClient({ fetch: fetchMock })
    const track = await client.getTrack('candana-dj', 'credo')
    expect(track.id).toBe('14624101')
    expect(fetchMock.mock.calls[0]?.[0] as string).toContain('/candana-dj/credo/')
  })

  it('resolves a pasted hearthis.at track URL end to end', async () => {
    const fetchMock = mockFetch(200, SAMPLE_TRACK)
    const client = createHearthisClient({ fetch: fetchMock })
    const track = await client.getTrackByUrl('https://hearthis.at/candana-dj/credo/')
    expect(track.permalink).toBe('credo')
  })

  it('rejects a URL from a different host', async () => {
    const client = createHearthisClient({ fetch: mockFetch(200, SAMPLE_TRACK) })
    await expect(client.getTrackByUrl('https://soundcloud.com/foo/bar')).rejects.toThrow(
      /Not a hearthis\.at track URL/,
    )
  })

  it('searches tracks and forwards the query', async () => {
    const fetchMock = mockFetch(200, [SAMPLE_TRACK])
    const client = createHearthisClient({ fetch: fetchMock })
    const results = await client.search('techno', { count: 10 })
    expect(results).toHaveLength(1)
    const calledUrl = fetchMock.mock.calls[0]?.[0] as string
    expect(calledUrl).toContain('/search/')
    expect(calledUrl).toContain('q=techno')
    expect(calledUrl).toContain('type=track')
  })

  it("lists a user's tracks (empty array — different data shape than a populated one)", async () => {
    const fetchMock = mockFetch(200, [])
    const client = createHearthisClient({ fetch: fetchMock })
    const tracks = await client.getUserTracks('nobody-yet')
    expect(tracks).toEqual([])
  })

  it("lists a user's tracks via ?type=tracks on the profile path, not /tracks/", async () => {
    // Regression test: /{permalink}/tracks/ 404s live as {"status":"error","message":"Content Gone"} —
    // confirmed against hearthis.at/yaniho. The real listing is /{permalink}/?type=tracks.
    const fetchMock = mockFetch(200, [SAMPLE_TRACK])
    const client = createHearthisClient({ fetch: fetchMock })
    await client.getUserTracks('yaniho', { count: 5 })
    const calledUrl = fetchMock.mock.calls[0]?.[0] as string
    expect(calledUrl).toMatch(/\/yaniho\/\?.*type=tracks/)
    expect(calledUrl).not.toContain('/yaniho/tracks/')
    expect(calledUrl).toContain('count=5')
  })

  it("lists a user's sets/playlists via ?type=playlists", async () => {
    const fetchMock = mockFetch(200, [
      {
        id: '378936',
        permalink: '378936-9675121',
        title: 'Recorded sets from gigs',
        description: 'Recordings',
        track_count: 176,
        artwork_url: null,
        user: SAMPLE_TRACK.user,
      },
    ])
    const client = createHearthisClient({ fetch: fetchMock })
    const sets = await client.getUserPlaylists('yaniho')
    expect(sets).toHaveLength(1)
    expect(sets[0]?.permalink).toBe('378936-9675121')
    const calledUrl = fetchMock.mock.calls[0]?.[0] as string
    expect(calledUrl).toMatch(/\/yaniho\/\?.*type=playlists/)
    expect(calledUrl).toContain('count=100')
  })

  it('lists tracks inside a set via /set/{permalink}/?type=tracks', async () => {
    const fetchMock = mockFetch(200, [SAMPLE_TRACK])
    const client = createHearthisClient({ fetch: fetchMock })
    const tracks = await client.getSetTracks('378936-9675121', { count: 50 })
    expect(tracks[0]?.title).toBe('Credo')
    const calledUrl = fetchMock.mock.calls[0]?.[0] as string
    expect(calledUrl).toMatch(/\/set\/378936-9675121\/\?.*type=tracks/)
    expect(calledUrl).toContain('count=50')
  })

  it('throws on a 200 response carrying {status:"error"} (a gone/unresolvable permalink)', async () => {
    const fetchMock = mockFetch(200, { status: 'error', message: 'Content Gone' })
    const client = createHearthisClient({ fetch: fetchMock })
    await expect(client.getUserTracks('some-old-handle')).rejects.toThrow(/Content Gone/)
  })

  it('sends key/secret when configured', async () => {
    const fetchMock = mockFetch(200, [])
    const client = createHearthisClient({ fetch: fetchMock, apiKey: 'k', apiSecret: 's' })
    await client.listCategories()
    const calledUrl = fetchMock.mock.calls[0]?.[0] as string
    expect(calledUrl).toContain('key=k')
    expect(calledUrl).toContain('secret=s')
  })

  it('throws on a non-ok HTTP response', async () => {
    const fetchMock = mockFetch(404, { success: false, message: 'not found' })
    const client = createHearthisClient({ fetch: fetchMock })
    await expect(client.getUser('nobody')).rejects.toThrow(/failed \(404\)/)
  })

  it('throws on a 200 response carrying {success:false} (rate limit, etc.)', async () => {
    const fetchMock = mockFetch(200, { success: false, message: 'limit reached' })
    const client = createHearthisClient({ fetch: fetchMock })
    await expect(client.search('x')).rejects.toThrow(/limit reached/)
  })
})

describe('parseHearthisUsername', () => {
  it('extracts the handle from a profile URL', () => {
    expect(parseHearthisUsername('https://hearthis.at/candana-dj/')).toBe('candana-dj')
  })

  it('accepts a bare handle', () => {
    expect(parseHearthisUsername('candana-dj')).toBe('candana-dj')
  })

  it('rejects a non-hearthis.at URL', () => {
    expect(parseHearthisUsername('https://soundcloud.com/candana-dj/')).toBeNull()
  })

  it('rejects empty input', () => {
    expect(parseHearthisUsername('')).toBeNull()
  })
})

describe('parseHearthisSetPermalink', () => {
  it('extracts the permalink from a set URL', () => {
    expect(parseHearthisSetPermalink('https://hearthis.at/set/378936-9675121/')).toBe(
      '378936-9675121',
    )
  })

  it('accepts a bare set permalink', () => {
    expect(parseHearthisSetPermalink('378936-9675121')).toBe('378936-9675121')
  })

  it('rejects a track URL', () => {
    expect(parseHearthisSetPermalink('https://hearthis.at/yaniho/credo/')).toBeNull()
  })

  it('rejects empty input', () => {
    expect(parseHearthisSetPermalink('')).toBeNull()
  })

  it('rejects a permalink with characters hearthis never uses', () => {
    expect(parseHearthisSetPermalink('not a set')).toBeNull()
    expect(parseHearthisSetPermalink('https://hearthis.at/set/not%20a%20set/')).toBeNull()
  })
})

describe('loginToHearthis', () => {
  it('returns the key/secret pair and premium flag on success', async () => {
    const fetchMock = mockFetch(200, {
      id: '9675121',
      username: 'Yaniho',
      permalink: 'yaniho',
      premium: true,
      key: 'DsuWnpSB31byqVm46ijNcYGzFUg2HQK7fI5ECZwaxrl8e0vMLhdA9PRJXOotTk',
      secret: '54u28474x284x2r21374d4e454r2w2b4t2',
    })
    const result = await loginToHearthis('artist@example.com', 'hunter2', { fetch: fetchMock })
    expect(result.premium).toBe(true)
    expect(result.auth).toEqual({
      key: 'DsuWnpSB31byqVm46ijNcYGzFUg2HQK7fI5ECZwaxrl8e0vMLhdA9PRJXOotTk',
      secret: '54u28474x284x2r21374d4e454r2w2b4t2',
    })
    const calledUrl = fetchMock.mock.calls[0]?.[0] as string
    expect(calledUrl).toContain('/login/')
    expect(calledUrl).toContain('email=artist%40example.com')
  })

  it('reports premium:false for a non-premium account (login itself still succeeds)', async () => {
    const fetchMock = mockFetch(200, { premium: false, key: 'k', secret: 's' })
    const result = await loginToHearthis('artist@example.com', 'hunter2', { fetch: fetchMock })
    expect(result.premium).toBe(false)
  })

  it('throws HearthisLoginError on wrong credentials', async () => {
    const fetchMock = mockFetch(401, { message: 'Invalid email or password.' })
    await expect(
      loginToHearthis('artist@example.com', 'wrong', { fetch: fetchMock }),
    ).rejects.toThrow(HearthisLoginError)
  })
})

describe('uploadTrackToHearthis', () => {
  const auth = { key: 'k', secret: 's' }

  it('uploads via multipart with the `file` field and returns the remote id/url', async () => {
    const fetchMock = mockFetch(200, {
      files: [{ id: '501', error: '', full: { permalink_url: 'https://hearthis.at/yaniho/set/' } }],
    })
    const result = await uploadTrackToHearthis(
      auth,
      { title: 'Set', audioBuffer: Buffer.from('x'), filename: 'set.mp3' },
      { fetch: fetchMock },
    )
    expect(result).toEqual({ remoteId: '501', url: 'https://hearthis.at/yaniho/set/' })

    const [calledUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(calledUrl).toContain('/upload_api.php')
    expect(calledUrl).toContain('key=k')
    expect(calledUrl).toContain('secret=s')
    const form = init.body as FormData
    expect(form.get('title')).toBe('Set')
    expect(form.get('file')).toBeInstanceOf(Blob)
  })

  it('throws HearthisPremiumRequiredError on a 403 (valid key/secret, no Premium)', async () => {
    const fetchMock = mockFetch(403, {
      files: [{ error: 'This API endpoint is only available for Premium users.' }],
    })
    await expect(
      uploadTrackToHearthis(
        auth,
        { title: 'Set', audioBuffer: Buffer.from('x'), filename: 'set.mp3' },
        { fetch: fetchMock },
      ),
    ).rejects.toThrow(HearthisPremiumRequiredError)
  })

  it('throws a plain Error on other failures (e.g. unsupported filetype)', async () => {
    const fetchMock = mockFetch(400, { files: [{ error: 'This filetype is not supported.' }] })
    await expect(
      uploadTrackToHearthis(
        auth,
        { title: 'Set', audioBuffer: Buffer.from('x'), filename: 'set.wav' },
        { fetch: fetchMock },
      ),
    ).rejects.toThrow(/not supported/)
  })
})

describe('hearthisTrackArtworkUrl', () => {
  it('prefers the retina artwork, then artwork_url, then the thumbnails', () => {
    expect(
      hearthisTrackArtworkUrl({
        artwork_url: 'https://img.hearthis.at/a.jpg',
        artwork_url_retina: 'https://img.hearthis.at/a@2x.jpg',
        thumb: 'https://img.hearthis.at/t.jpg',
      }),
    ).toBe('https://img.hearthis.at/a@2x.jpg')
    expect(hearthisTrackArtworkUrl({ artwork_url: 'https://img.hearthis.at/a.jpg' })).toBe(
      'https://img.hearthis.at/a.jpg',
    )
    expect(
      hearthisTrackArtworkUrl({
        artwork_url: '',
        thumb_hires: ' https://img.hearthis.at/th.jpg ',
        thumb: 'https://img.hearthis.at/t.jpg',
      }),
    ).toBe('https://img.hearthis.at/th.jpg')
    expect(hearthisTrackArtworkUrl({ thumb: 'https://img.hearthis.at/t.jpg' })).toBe(
      'https://img.hearthis.at/t.jpg',
    )
  })

  it('is null when no field holds a URL', () => {
    expect(hearthisTrackArtworkUrl({})).toBeNull()
    expect(hearthisTrackArtworkUrl({ artwork_url: '  ', thumb: 'not-a-url' })).toBeNull()
  })
})
