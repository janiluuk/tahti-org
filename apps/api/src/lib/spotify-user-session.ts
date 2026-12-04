// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import {
  buildSpotifyAuthorizeUrl,
  exchangeSpotifyAuthCode,
  refreshSpotifyUserToken,
  SPOTIFY_PLAYLIST_OAUTH_SCOPE,
} from '@tahti/shared'
import { config } from '../config.js'
import { decryptStreamKey, encryptStreamKey } from './stream-key-enc.js'
import { spotifyConfigured } from './spotify-session.js'

const EXPIRY_SAFETY_MARGIN_MS = 60_000

export { spotifyConfigured }

export function buildSpotifyUserAuthorizeUrl(state: string): string {
  return buildSpotifyAuthorizeUrl({
    clientId: config.spotify.clientId,
    redirectUri: config.spotify.redirectUri,
    state,
    scope: SPOTIFY_PLAYLIST_OAUTH_SCOPE,
  })
}

export async function storeSpotifyUserTokens(
  prisma: PrismaClient,
  userId: string,
  code: string,
): Promise<void> {
  const token = await exchangeSpotifyAuthCode(
    {
      clientId: config.spotify.clientId,
      clientSecret: config.spotify.clientSecret,
      redirectUri: config.spotify.redirectUri,
    },
    code,
  )
  await prisma.user.update({
    where: { id: userId },
    data: {
      spotifyAccessTokenEnc: encryptStreamKey(token.accessToken),
      spotifyRefreshTokenEnc: token.refreshToken ? encryptStreamKey(token.refreshToken) : null,
      spotifyTokenExpiresAt: new Date(token.expiresAt),
    },
  })
}

export async function clearSpotifyUserConnection(
  prisma: PrismaClient,
  userId: string,
): Promise<void> {
  await prisma.user.update({
    where: { id: userId },
    data: {
      spotifyAccessTokenEnc: null,
      spotifyRefreshTokenEnc: null,
      spotifyTokenExpiresAt: null,
    },
  })
}

export async function getValidSpotifyUserAccessToken(
  prisma: PrismaClient,
  userId: string,
): Promise<string | null> {
  const row = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      spotifyAccessTokenEnc: true,
      spotifyRefreshTokenEnc: true,
      spotifyTokenExpiresAt: true,
    },
  })
  if (!row?.spotifyAccessTokenEnc) return null

  const expiresAt = row.spotifyTokenExpiresAt?.getTime() ?? 0
  if (expiresAt - EXPIRY_SAFETY_MARGIN_MS > Date.now()) {
    return decryptStreamKey(row.spotifyAccessTokenEnc)
  }
  if (!row.spotifyRefreshTokenEnc) {
    await clearSpotifyUserConnection(prisma, userId)
    return null
  }

  try {
    const refreshed = await refreshSpotifyUserToken(
      {
        clientId: config.spotify.clientId,
        clientSecret: config.spotify.clientSecret,
      },
      decryptStreamKey(row.spotifyRefreshTokenEnc),
    )
    await prisma.user.update({
      where: { id: userId },
      data: {
        spotifyAccessTokenEnc: encryptStreamKey(refreshed.accessToken),
        spotifyRefreshTokenEnc: refreshed.refreshToken
          ? encryptStreamKey(refreshed.refreshToken)
          : row.spotifyRefreshTokenEnc,
        spotifyTokenExpiresAt: new Date(refreshed.expiresAt),
      },
    })
    return refreshed.accessToken
  } catch {
    await clearSpotifyUserConnection(prisma, userId)
    return null
  }
}
