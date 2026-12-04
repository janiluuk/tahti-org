// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { ImportOAuthConnectStatusSchema, SpotifyPlaylistsResponseSchema } from '@tahti/shared'
import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'
import { config } from '../../config.js'
import { encryptStreamKey } from '../../lib/stream-key-enc.js'

const PREFIX = 'spotify-oauth-'

describe('Spotify user OAuth + playlists', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let cookie: string
  let userId: string
  const original = { ...config.spotify }

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const user = await createTestArtist(prisma, {
      email: `${PREFIX}user@example.com`,
      username: 'spotify-oauth-user',
    })
    userId = user.id
    cookie = await sessionCookieFor(prisma, user.id)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    config.spotify.clientId = original.clientId
    config.spotify.clientSecret = original.clientSecret
    config.spotify.redirectUri = original.redirectUri
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('status requires a signed-in account', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/me/spotify' })
    expect(res.statusCode).toBe(401)
  })

  it('reports configured only when client id and secret are set', async () => {
    config.spotify.clientId = 'client-id'
    config.spotify.clientSecret = 'client-secret'
    const both = await app.inject({ method: 'GET', url: '/api/me/spotify', headers: { cookie } })
    expect(ImportOAuthConnectStatusSchema.parse(both.json())).toEqual({
      connected: false,
      configured: true,
    })

    config.spotify.clientSecret = ''
    const idOnly = await app.inject({ method: 'GET', url: '/api/me/spotify', headers: { cookie } })
    expect(idOnly.json()).toEqual({ connected: false, configured: false })
  })

  it('oauth start redirects to Spotify with a state cookie', async () => {
    config.spotify.clientId = 'client-id'
    config.spotify.clientSecret = 'client-secret'
    const res = await app.inject({
      method: 'GET',
      url: '/api/me/spotify/oauth/start',
      headers: { cookie },
    })
    expect(res.statusCode).toBe(302)
    const target = new URL(res.headers.location as string)
    expect(target.hostname).toBe('accounts.spotify.com')
    expect(target.searchParams.get('client_id')).toBe('client-id')
    expect(target.searchParams.get('scope')).toContain('playlist-read-private')
    const state = target.searchParams.get('state')
    expect(state).toBeTruthy()
    expect(String(res.headers['set-cookie'])).toContain(
      `${config.spotify.oauthStateCookie}=${state}`,
    )
  })

  it('callback with a mismatched state redirects to Listen as an error', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/me/spotify/oauth/callback?code=abc&state=not-the-cookie',
      headers: { cookie },
    })
    expect(res.statusCode).toBe(302)
    expect(res.headers.location).toBe(`${config.appUrl}/listen?spotify=error`)
  })

  it('playlists are refused until the account is connected', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/me/spotify/playlists',
      headers: { cookie },
    })
    expect(res.statusCode).toBe(403)
    expect(res.json().code).toBe('PROVIDER_NOT_CONNECTED')
  })

  it('lists playlists for a connected account', async () => {
    await prisma.user.update({
      where: { id: userId },
      data: {
        spotifyAccessTokenEnc: encryptStreamKey('sp-token'),
        spotifyRefreshTokenEnc: encryptStreamKey('sp-refresh'),
        spotifyTokenExpiresAt: new Date(Date.now() + 60 * 60_000),
      },
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          items: [
            {
              id: 'pl1',
              name: 'Night drive',
              tracks: { total: 12 },
              images: [{ url: 'https://i.scdn.co/image/1' }],
              external_urls: { spotify: 'https://open.spotify.com/playlist/pl1' },
            },
          ],
          next: null,
        }),
      ),
    )

    const res = await app.inject({
      method: 'GET',
      url: '/api/me/spotify/playlists',
      headers: { cookie },
    })
    expect(res.statusCode).toBe(200)
    expect(SpotifyPlaylistsResponseSchema.parse(res.json())).toEqual({
      playlists: [
        {
          id: 'pl1',
          title: 'Night drive',
          trackCount: 12,
          artworkUrl: 'https://i.scdn.co/image/1',
          permalinkUrl: 'https://open.spotify.com/playlist/pl1',
        },
      ],
    })
  })

  it('disconnect clears tokens', async () => {
    await prisma.user.update({
      where: { id: userId },
      data: {
        spotifyAccessTokenEnc: encryptStreamKey('sp-token'),
        spotifyRefreshTokenEnc: encryptStreamKey('sp-refresh'),
        spotifyTokenExpiresAt: new Date(Date.now() + 60_000),
      },
    })
    config.spotify.clientId = 'client-id'
    config.spotify.clientSecret = 'client-secret'
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/me/spotify',
      headers: { cookie },
    })
    expect(ImportOAuthConnectStatusSchema.parse(res.json())).toEqual({
      connected: false,
      configured: true,
    })
    const row = await prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        spotifyAccessTokenEnc: true,
        spotifyRefreshTokenEnc: true,
        spotifyTokenExpiresAt: true,
      },
    })
    expect(row.spotifyAccessTokenEnc).toBeNull()
    expect(row.spotifyRefreshTokenEnc).toBeNull()
    expect(row.spotifyTokenExpiresAt).toBeNull()
  })
})
