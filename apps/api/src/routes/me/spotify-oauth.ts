// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { randomBytes } from 'node:crypto'
import type { FastifyPluginAsync } from 'fastify'
import {
  ImportOAuthConnectStatusSchema,
  PROVIDER_NOT_CONNECTED,
  SpotifyPlaylistsResponseSchema,
  SpotifyPlaylistMetaResponseSchema,
  getSpotifyPlaylist,
  listSpotifyUserPlaylists,
  parseSpotifyPlaylistId,
  openApiRedirectResponse,
  openApiResponse,
} from '@tahti/shared'
import { requireAuth } from '../../plugins/auth.js'
import { config } from '../../config.js'
import { getSpotifyAppToken } from '../../lib/spotify-session.js'
import {
  buildSpotifyUserAuthorizeUrl,
  clearSpotifyUserConnection,
  getValidSpotifyUserAccessToken,
  spotifyConfigured,
  storeSpotifyUserTokens,
} from '../../lib/spotify-user-session.js'

const OAUTH_STATE_MAX_AGE_SEC = 600

const spotifyOAuthRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/me/spotify',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['imports'],
        summary: 'Spotify user OAuth connection status',
        description:
          'Whether the caller has connected Spotify for Listen playlists, and whether this server has Spotify OAuth configured.',
        response: openApiResponse(ImportOAuthConnectStatusSchema, 'ImportOAuthConnectStatus'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const row = await fastify.prisma.user.findUnique({
        where: { id: user.id },
        select: { spotifyAccessTokenEnc: true },
      })
      return reply.send({
        connected: Boolean(row?.spotifyAccessTokenEnc),
        configured: spotifyConfigured(),
      })
    },
  )

  fastify.get(
    '/api/me/spotify/oauth/start',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['imports'],
        summary: 'Start Spotify user OAuth',
        description:
          'Browser navigation, not a fetch: sets a short-lived state cookie and redirects to Spotify. Answers 503 when Spotify is not configured.',
        response: openApiRedirectResponse(302),
      },
    },
    async (request, reply) => {
      if (!spotifyConfigured()) {
        return reply.status(503).send({ error: 'Spotify OAuth is not configured' })
      }

      const state = randomBytes(16).toString('hex')
      reply.setCookie(config.spotify.oauthStateCookie, state, {
        httpOnly: true,
        secure: config.isProd,
        sameSite: 'lax',
        maxAge: OAUTH_STATE_MAX_AGE_SEC,
        path: '/',
      })

      return reply.redirect(302, buildSpotifyUserAuthorizeUrl(state))
    },
  )

  fastify.get(
    '/api/me/spotify/oauth/callback',
    {
      schema: {
        tags: ['imports'],
        summary: 'Spotify user OAuth callback',
        description:
          'Spotify redirects the browser here with `code` and `state`. Always redirects to Listen with `?spotify=connected`, `?spotify=error` or `?spotify=login`.',
        response: openApiRedirectResponse(302),
      },
    },
    async (request, reply) => {
      const query = request.query as Record<string, string>
      const code = query.code
      const state = query.state
      const listenUrl = `${config.appUrl}/listen`

      const cookieState = request.cookies[config.spotify.oauthStateCookie]
      if (!code || !state || state !== cookieState) {
        return reply.redirect(302, `${listenUrl}?spotify=error`)
      }

      if (!request.sessionUser) {
        return reply.redirect(302, `${listenUrl}?spotify=login`)
      }

      try {
        await storeSpotifyUserTokens(fastify.prisma, request.sessionUser.id, code)
        reply.clearCookie(config.spotify.oauthStateCookie, { path: '/' })
        return reply.redirect(302, `${listenUrl}?spotify=connected`)
      } catch {
        return reply.redirect(302, `${listenUrl}?spotify=error`)
      }
    },
  )

  fastify.delete(
    '/api/me/spotify',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['imports'],
        summary: 'Disconnect Spotify user OAuth',
        response: openApiResponse(ImportOAuthConnectStatusSchema, 'ImportOAuthConnectStatus'),
      },
    },
    async (request, reply) => {
      await clearSpotifyUserConnection(fastify.prisma, request.sessionUser!.id)
      return reply.send({ connected: false, configured: spotifyConfigured() })
    },
  )

  fastify.get(
    '/api/me/spotify/playlists',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['imports'],
        summary: 'List Spotify playlists for the connected user',
        description:
          "The caller's Spotify playlists after user OAuth. 403 PROVIDER_NOT_CONNECTED when not linked.",
        response: openApiResponse(SpotifyPlaylistsResponseSchema, 'SpotifyPlaylistsResponse'),
      },
    },
    async (request, reply) => {
      const token = await getValidSpotifyUserAccessToken(fastify.prisma, request.sessionUser!.id)
      if (!token) {
        return reply.status(403).send({
          error: 'Spotify account not connected',
          code: PROVIDER_NOT_CONNECTED,
        })
      }
      try {
        const playlists = await listSpotifyUserPlaylists(token)
        return reply.send({ playlists })
      } catch {
        return reply.status(502).send({ error: 'Spotify playlist list failed' })
      }
    },
  )

  fastify.get(
    '/api/v1/imports/spotify/playlist-meta',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['imports'],
        summary: 'Spotify playlist metadata by URL',
        description:
          'Title and artwork for a public Spotify playlist (paste auto-name on Listen). Uses the app token.',
        response: openApiResponse(SpotifyPlaylistMetaResponseSchema, 'SpotifyPlaylistMetaResponse'),
      },
    },
    async (request, reply) => {
      if (!spotifyConfigured()) {
        return reply.status(503).send({ error: 'Spotify is not configured' })
      }
      const query = request.query as Record<string, string>
      const playlistId = query.playlistUrl ? parseSpotifyPlaylistId(query.playlistUrl) : null
      if (!playlistId) {
        return reply
          .status(400)
          .send({ error: 'Could not parse a Spotify playlist from playlistUrl' })
      }
      try {
        const token = await getSpotifyAppToken()
        const playlist = await getSpotifyPlaylist(token, playlistId)
        return reply.send({
          playlist: {
            id: playlist.id,
            title: playlist.title,
            trackCount: playlist.trackCount,
            artworkUrl: playlist.artworkUrl,
            permalinkUrl:
              playlist.permalinkUrl ?? `https://open.spotify.com/playlist/${playlist.id}`,
          },
        })
      } catch {
        return reply.status(502).send({ error: 'Spotify playlist lookup failed' })
      }
    },
  )
}

export default spotifyOAuthRoutes
