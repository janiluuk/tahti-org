// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

/**
 * Mixed-source collections brief: Spotify search + embed, plus Listen-widget
 * user OAuth helpers for listing the caller's playlists. Catalog browsing uses
 * an app-level Client Credentials Grant; "your playlists" uses Authorization
 * Code. We never fetch or store Spotify audio; every track this module returns
 * is a reference (URI) for an official embed.
 */

const SPOTIFY_TOKEN_URL = 'https://accounts.spotify.com/api/token'
const SPOTIFY_API_BASE = 'https://api.spotify.com/v1'
const SPOTIFY_AUTHORIZE_URL = 'https://accounts.spotify.com/authorize'

/** Scopes for Listen "your playlists" (private + collaborative). */
export const SPOTIFY_PLAYLIST_OAUTH_SCOPE = 'playlist-read-private playlist-read-collaborative'

/** Spotify cover-art CDN — the only host the image proxy route is allowed to fetch from. */
export const SPOTIFY_IMAGE_CDN_HOST = 'i.scdn.co'

export interface SpotifyOAuthConfig {
  clientId: string
  clientSecret: string
}

export interface SpotifyAppToken {
  accessToken: string
  expiresAt: number // epoch ms
}

/** Client Credentials Grant — app-level token, no user context, search/catalog scope only. */
export async function fetchSpotifyAppToken(config: SpotifyOAuthConfig): Promise<SpotifyAppToken> {
  const basic = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64')
  const res = await fetch(SPOTIFY_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${basic}`,
    },
    body: new URLSearchParams({ grant_type: 'client_credentials' }),
  })
  if (!res.ok) throw new Error('Spotify token request failed')
  const data = (await res.json()) as { access_token?: string; expires_in?: number }
  if (!data.access_token) throw new Error('No access token in Spotify token response')
  return {
    accessToken: data.access_token,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
  }
}

/** Extracts the 22-char base62 ID from a spotify:track:ID URI. Returns null if malformed. */
export function trackIdFromSpotifyUri(uri: string): string | null {
  const m = /^spotify:track:([A-Za-z0-9]+)$/.exec(uri.trim())
  return m ? m[1] : null
}

export function spotifyTrackUri(trackId: string): string {
  return `spotify:track:${trackId}`
}

/**
 * Resolves an artist ID from a pasted Spotify artist URL, a spotify:artist:ID URI,
 * or a bare ID. Returns null if none of those patterns match.
 */
export function parseSpotifyArtistId(input: string): string | null {
  const trimmed = input.trim()

  const uriMatch = /^spotify:artist:([A-Za-z0-9]+)$/.exec(trimmed)
  if (uriMatch) return uriMatch[1]

  try {
    const url = new URL(trimmed)
    if (url.hostname === 'open.spotify.com' || url.hostname.endsWith('.spotify.com')) {
      const pathMatch = /\/artist\/([A-Za-z0-9]+)/.exec(url.pathname)
      if (pathMatch) return pathMatch[1]
    }
    return null
  } catch {
    // Not a URL — treat a bare 22-char base62 token as an ID.
    return /^[A-Za-z0-9]{22}$/.test(trimmed) ? trimmed : null
  }
}

/**
 * Resolves a playlist ID from a pasted Spotify playlist URL, a
 * spotify:playlist:ID URI, or a bare ID. Accepts intl paths
 * (`/intl-fi/playlist/…`) and tracking query params.
 */
export function parseSpotifyPlaylistId(input: string): string | null {
  const trimmed = input.trim()

  const uriMatch = /^spotify:playlist:([A-Za-z0-9]+)$/.exec(trimmed)
  if (uriMatch) return uriMatch[1]

  try {
    const url = new URL(trimmed)
    if (url.hostname === 'open.spotify.com' || url.hostname.endsWith('.spotify.com')) {
      const pathMatch = /\/playlist\/([A-Za-z0-9]+)/.exec(url.pathname)
      if (pathMatch) return pathMatch[1]
    }
    return null
  } catch {
    return /^[A-Za-z0-9]{22}$/.test(trimmed) ? trimmed : null
  }
}

export interface SpotifyTrackResult {
  uri: string
  title: string
  artists: string[]
  /** Primary (first-credited) artist's id — used to look up genre on add, not shown in the UI. */
  artistId: string | null
  album: string | null
  durationSec: number
  coverUrl: string | null
}

interface RawSpotifyTrack {
  id: string
  uri: string
  name: string
  duration_ms: number
  artists?: Array<{ id: string; name: string }>
  album?: { name?: string; images?: Array<{ url: string }> }
}

function mapSpotifyTrack(track: RawSpotifyTrack): SpotifyTrackResult {
  return {
    uri: track.uri,
    title: track.name,
    artists: (track.artists ?? []).map((a) => a.name),
    artistId: track.artists?.[0]?.id ?? null,
    album: track.album?.name ?? null,
    durationSec: Math.round(track.duration_ms / 1000),
    coverUrl: track.album?.images?.[0]?.url ?? null,
  }
}

async function spotifyApiGet<T>(accessToken: string, path: string): Promise<T> {
  const res = await fetch(`${SPOTIFY_API_BASE}${path}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!res.ok) throw new Error(`Spotify API request failed (${res.status}): ${path}`)
  return (await res.json()) as T
}

export async function searchSpotifyTracks(
  accessToken: string,
  query: string,
  limit = 20,
): Promise<SpotifyTrackResult[]> {
  const params = new URLSearchParams({ q: query, type: 'track', limit: String(limit) })
  const data = await spotifyApiGet<{ tracks: { items: RawSpotifyTrack[] } }>(
    accessToken,
    `/search?${params.toString()}`,
  )
  return data.tracks.items.map(mapSpotifyTrack)
}

export async function getSpotifyTrack(
  accessToken: string,
  trackId: string,
): Promise<SpotifyTrackResult> {
  const data = await spotifyApiGet<RawSpotifyTrack>(accessToken, `/tracks/${trackId}`)
  return mapSpotifyTrack(data)
}

export interface SpotifyArtistResult {
  id: string
  name: string
  imageUrl: string | null
  genres: string[]
}

interface RawSpotifyArtist {
  id: string
  name: string
  images?: Array<{ url: string }>
  genres?: string[]
}

/** Fetches artist metadata — used to verify a pasted artist URL/ID is real before saving it. */
export async function getSpotifyArtist(
  accessToken: string,
  artistId: string,
): Promise<SpotifyArtistResult> {
  const data = await spotifyApiGet<RawSpotifyArtist>(accessToken, `/artists/${artistId}`)
  return {
    id: data.id,
    name: data.name,
    imageUrl: data.images?.[0]?.url ?? null,
    genres: data.genres ?? [],
  }
}

/**
 * Lists tracks where `artistId` is the primary (first-credited) artist, across
 * that artist's albums/singles — the catalogue view for "Your tracks" / "By
 * artist URL", not the listener's saved-library `me/tracks` endpoint.
 */
export async function getSpotifyArtistTracks(
  accessToken: string,
  artistId: string,
  limit = 50,
): Promise<SpotifyTrackResult[]> {
  const albumsData = await spotifyApiGet<{ items: Array<{ id: string }> }>(
    accessToken,
    `/artists/${artistId}/albums?include_groups=album,single&limit=${limit}`,
  )

  const tracks: SpotifyTrackResult[] = []
  for (const album of albumsData.items) {
    const albumTracks = await spotifyApiGet<{ items: RawSpotifyTrack[] }>(
      accessToken,
      `/albums/${album.id}/tracks?limit=50`,
    )
    for (const track of albumTracks.items) {
      if (track.artists?.[0]?.id === artistId) {
        tracks.push(mapSpotifyTrack(track))
      }
    }
    if (tracks.length >= limit) break
  }
  return tracks.slice(0, limit)
}

/**
 * Public playlist tracks (Client Credentials). Private / region-blocked
 * playlists fail at the Spotify API — callers surface that as 502.
 */
export async function getSpotifyPlaylistTracks(
  accessToken: string,
  playlistId: string,
  limit = 100,
): Promise<SpotifyTrackResult[]> {
  const params = new URLSearchParams({
    limit: String(Math.min(limit, 100)),
    fields: 'items(track(id,uri,name,duration_ms,artists(id,name),album(name,images)))',
  })
  const data = await spotifyApiGet<{
    items: Array<{ track: RawSpotifyTrack | null }>
  }>(accessToken, `/playlists/${encodeURIComponent(playlistId)}/tracks?${params}`)

  const tracks: SpotifyTrackResult[] = []
  for (const item of data.items) {
    if (!item.track?.id) continue
    tracks.push(mapSpotifyTrack(item.track))
    if (tracks.length >= limit) break
  }
  return tracks
}

export interface SpotifyUserToken {
  accessToken: string
  refreshToken: string | null
  expiresAt: number
}

export function buildSpotifyAuthorizeUrl(params: {
  clientId: string
  redirectUri: string
  state: string
  scope?: string
}): string {
  const url = new URL(SPOTIFY_AUTHORIZE_URL)
  url.searchParams.set('client_id', params.clientId)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('redirect_uri', params.redirectUri)
  url.searchParams.set('state', params.state)
  url.searchParams.set('scope', params.scope ?? SPOTIFY_PLAYLIST_OAUTH_SCOPE)
  url.searchParams.set('show_dialog', 'false')
  return url.toString()
}

export async function exchangeSpotifyAuthCode(
  config: SpotifyOAuthConfig & { redirectUri: string },
  code: string,
): Promise<SpotifyUserToken> {
  const basic = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64')
  const res = await fetch(SPOTIFY_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${basic}`,
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: config.redirectUri,
    }),
  })
  if (!res.ok) throw new Error('Spotify token exchange failed')
  const data = (await res.json()) as {
    access_token?: string
    refresh_token?: string
    expires_in?: number
  }
  if (!data.access_token) throw new Error('No access token in Spotify token response')
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? null,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
  }
}

export async function refreshSpotifyUserToken(
  config: SpotifyOAuthConfig,
  refreshToken: string,
): Promise<SpotifyUserToken> {
  const basic = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64')
  const res = await fetch(SPOTIFY_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${basic}`,
    },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    }),
  })
  if (!res.ok) throw new Error('Spotify token refresh failed')
  const data = (await res.json()) as {
    access_token?: string
    refresh_token?: string
    expires_in?: number
  }
  if (!data.access_token) throw new Error('No access token in Spotify refresh response')
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? refreshToken,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
  }
}

export interface SpotifyPlaylistSummaryResult {
  id: string
  title: string
  trackCount: number
  artworkUrl: string | null
  permalinkUrl: string | null
}

interface RawSpotifyPlaylist {
  id: string
  name: string
  tracks?: { total?: number }
  images?: Array<{ url: string }>
  external_urls?: { spotify?: string }
}

function mapSpotifyPlaylist(playlist: RawSpotifyPlaylist): SpotifyPlaylistSummaryResult {
  return {
    id: playlist.id,
    title: playlist.name,
    trackCount: playlist.tracks?.total ?? 0,
    artworkUrl: playlist.images?.[0]?.url ?? null,
    permalinkUrl:
      playlist.external_urls?.spotify ?? `https://open.spotify.com/playlist/${playlist.id}`,
  }
}

/** Lists playlists for the authorized user (user access token). */
export async function listSpotifyUserPlaylists(
  accessToken: string,
  limit = 50,
): Promise<SpotifyPlaylistSummaryResult[]> {
  const playlists: SpotifyPlaylistSummaryResult[] = []
  let path: string | null = `/me/playlists?limit=${Math.min(limit, 50)}&offset=0`
  while (path && playlists.length < limit) {
    const pagePath: string = path
    const data: { items: RawSpotifyPlaylist[]; next: string | null } = await spotifyApiGet(
      accessToken,
      pagePath,
    )
    for (const item of data.items) {
      if (!item?.id) continue
      playlists.push(mapSpotifyPlaylist(item))
      if (playlists.length >= limit) break
    }
    if (!data.next || playlists.length >= limit) {
      path = null
      break
    }
    const nextUrl = new URL(data.next)
    path = `${nextUrl.pathname.replace(/^\/v1/, '')}${nextUrl.search}`
  }
  return playlists
}

/** Public playlist metadata (app or user token) for paste auto-name. */
export async function getSpotifyPlaylist(
  accessToken: string,
  playlistId: string,
): Promise<SpotifyPlaylistSummaryResult> {
  const data = await spotifyApiGet<RawSpotifyPlaylist>(
    accessToken,
    `/playlists/${encodeURIComponent(playlistId)}?fields=id,name,tracks(total),images,external_urls`,
  )
  return mapSpotifyPlaylist(data)
}
