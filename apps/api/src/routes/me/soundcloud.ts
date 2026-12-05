// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { randomBytes } from 'node:crypto'
import type { FastifyPluginAsync } from 'fastify'
import { restrictionErrorMessage } from '@tahti/db'
import {
  SoundcloudImportRequestSchema,
  SoundcloudImportResponseSchema,
  SoundcloudTrackListSchema,
  ImportOAuthConnectStatusSchema,
  PROVIDER_NOT_CONNECTED,
  PROVIDER_TOKEN_EXPIRED,
  openApiRedirectResponse,
  openApiBody,
  openApiResponse,
  openApiResponses,
} from '@tahti/shared'
import { requireAuth } from '../../plugins/auth.js'
import { config } from '../../config.js'
import { encryptStreamKey, decryptStreamKey } from '../../lib/stream-key-enc.js'
import { enqueueCloudImportSoundcloud } from '../../lib/queue.js'
import {
  SOUNDCLOUD_API,
  SoundcloudApiError,
  soundcloudCollect,
  soundcloudGet,
  type ScTrack,
} from '../../lib/soundcloud-api.js'
import { parseSoundcloudUsername } from '../../lib/soundcloud-username.js'
import { handlerValidatedBody } from '../../lib/handler-validated-body.js'

const OAUTH_STATE_MAX_AGE_SEC = 600
const SOUNDCLOUD_AUTHORIZE_URL = 'https://soundcloud.com/connect'
const SOUNDCLOUD_TOKEN_URL = 'https://api.soundcloud.com/oauth2/token'

/** The token exchange needs the secret too, so a client id alone is not "configured". */
function soundcloudConfigured(): boolean {
  return Boolean(config.soundcloud.clientId && config.soundcloud.clientSecret)
}

type ScResolveUser = { kind?: string; id: number | string }

async function soundcloudClientCredentialsToken(): Promise<string | null> {
  if (!soundcloudConfigured()) return null
  const res = await fetch(SOUNDCLOUD_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: config.soundcloud.clientId,
      client_secret: config.soundcloud.clientSecret,
    }),
  })
  if (!res.ok) return null
  const data = (await res.json()) as { access_token?: string }
  return data.access_token?.trim() || null
}

function mapDownloadableTracks(
  collection: Array<
    ScTrack & { download_url?: string | null; created_at?: string | null; duration?: number | null }
  >,
) {
  return collection
    .filter((t) => t.downloadable && t.download_url)
    .map((t) => ({
      id: String(t.id),
      title: t.title?.trim() || 'Untitled',
      durationMs: Math.max(0, t.duration ?? 0),
      artworkUrl: t.artwork_url ?? null,
      downloadable: true,
      createdAt: t.created_at ?? new Date(0).toISOString(),
    }))
}

const soundcloudRoutes: FastifyPluginAsync = async (fastify) => {
  // GET /api/me/soundcloud — connection status
  fastify.get(
    '/api/me/soundcloud',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['imports'],
        summary: 'SoundCloud connection status',
        description:
          'Whether the caller has connected SoundCloud, and whether this server has SoundCloud OAuth configured at all.',
        response: openApiResponse(ImportOAuthConnectStatusSchema, 'ImportOAuthConnectStatus'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const row = await fastify.prisma.user.findUnique({
        where: { id: user.id },
        select: { soundcloudAccessTokenEnc: true },
      })
      return reply.send({
        connected: Boolean(row?.soundcloudAccessTokenEnc),
        configured: soundcloudConfigured(),
      })
    },
  )

  // GET /api/me/soundcloud/oauth/start — redirect to SoundCloud authorize
  fastify.get(
    '/api/me/soundcloud/oauth/start',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['imports'],
        summary: 'Start SoundCloud OAuth',
        description:
          'Browser navigation, not a fetch: sets a short-lived state cookie and redirects to SoundCloud. Answers 503 when SoundCloud OAuth is not configured.',
        response: openApiRedirectResponse(302),
      },
    },
    async (request, reply) => {
      if (!soundcloudConfigured()) {
        return reply.status(503).send({ error: 'SoundCloud OAuth is not configured' })
      }

      const state = randomBytes(16).toString('hex')
      reply.setCookie(config.soundcloud.oauthStateCookie, state, {
        httpOnly: true,
        secure: config.isProd,
        sameSite: 'lax',
        maxAge: OAUTH_STATE_MAX_AGE_SEC,
        path: '/',
      })

      const url = new URL(SOUNDCLOUD_AUTHORIZE_URL)
      url.searchParams.set('client_id', config.soundcloud.clientId)
      url.searchParams.set('redirect_uri', config.soundcloud.redirectUri)
      url.searchParams.set('response_type', 'code')
      url.searchParams.set('scope', 'non-expiring')
      url.searchParams.set('state', state)
      return reply.redirect(302, url.toString())
    },
  )

  // GET /api/me/soundcloud/oauth/callback — exchange code for token
  fastify.get(
    '/api/me/soundcloud/oauth/callback',
    {
      schema: {
        tags: ['imports'],
        summary: 'SoundCloud OAuth callback',
        description:
          'SoundCloud redirects the browser here with `code` and `state`. Always redirects to the dashboard import page with `?sc=connected`, `?sc=error` or `?sc=login`.',
        response: openApiRedirectResponse(302),
      },
    },
    async (request, reply) => {
      const query = request.query as Record<string, string>
      const code = query.code
      const state = query.state

      const cookieState = request.cookies[config.soundcloud.oauthStateCookie]
      if (!code || !state || state !== cookieState) {
        return reply.redirect(302, `${config.appUrl}/dashboard/upload/import/soundcloud?sc=error`)
      }

      // SEC-014: use request.sessionUser (populated by the global auth
      // preHandler via lib/session.ts's validateSession) instead of
      // re-deriving it from the raw cookie — the manual version below skipped
      // validateSession's session.user.deletedAt check.
      if (!request.sessionUser) {
        return reply.redirect(302, `${config.appUrl}/dashboard/upload/import/soundcloud?sc=login`)
      }
      const sessionUserId = request.sessionUser.id

      try {
        const tokenRes = await fetch(SOUNDCLOUD_TOKEN_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: config.soundcloud.clientId,
            client_secret: config.soundcloud.clientSecret,
            redirect_uri: config.soundcloud.redirectUri,
            code,
          }),
        })

        if (!tokenRes.ok) throw new Error('Token exchange failed')

        const tokenData = (await tokenRes.json()) as { access_token?: string }
        if (!tokenData.access_token) throw new Error('No access token in response')

        await fastify.prisma.user.update({
          where: { id: sessionUserId },
          data: { soundcloudAccessTokenEnc: encryptStreamKey(tokenData.access_token) },
        })

        reply.clearCookie(config.soundcloud.oauthStateCookie, { path: '/' })
        return reply.redirect(
          302,
          `${config.appUrl}/dashboard/upload/import/soundcloud?sc=connected`,
        )
      } catch {
        return reply.redirect(302, `${config.appUrl}/dashboard/upload/import/soundcloud?sc=error`)
      }
    },
  )

  // DELETE /api/me/soundcloud — disconnect
  fastify.delete(
    '/api/me/soundcloud',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['imports'],
        summary: 'Disconnect SoundCloud',
        response: openApiResponse(ImportOAuthConnectStatusSchema, 'ImportOAuthConnectStatus'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      await fastify.prisma.user.update({
        where: { id: user.id },
        data: { soundcloudAccessTokenEnc: null },
      })
      return reply.send({ connected: false, configured: soundcloudConfigured() })
    },
  )

  // GET /api/me/soundcloud/by-username?profileUrl= — downloadable tracks for a profile
  // (linked social name / pasted URL). Uses the caller's OAuth token when connected,
  // otherwise the app's client-credentials token when SoundCloud is configured.
  fastify.get(
    '/api/me/soundcloud/by-username',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['imports'],
        summary: 'List downloadable SoundCloud tracks by profile',
        description:
          'Resolves a SoundCloud profile URL or handle (e.g. yani-ho) and returns downloadable tracks. 400 when the profile cannot be parsed; 503 when SoundCloud is not configured and the caller has no connected token.',
        response: openApiResponse(SoundcloudTrackListSchema, 'SoundcloudTrackList'),
      },
    },
    async (request, reply) => {
      const query = request.query as Record<string, string>
      const username = query.profileUrl ? parseSoundcloudUsername(query.profileUrl) : null
      if (!username) {
        return reply
          .status(400)
          .send({ error: 'Could not parse a SoundCloud handle from profileUrl' })
      }

      const user = request.sessionUser!
      const row = await fastify.prisma.user.findUnique({
        where: { id: user.id },
        select: { soundcloudAccessTokenEnc: true },
      })
      const token =
        (row?.soundcloudAccessTokenEnc ? decryptStreamKey(row.soundcloudAccessTokenEnc) : null) ??
        (await soundcloudClientCredentialsToken())
      if (!token) {
        return reply.status(503).send({
          error: 'SoundCloud is not configured',
          code: PROVIDER_NOT_CONNECTED,
        })
      }

      try {
        const profileUrl = `https://soundcloud.com/${encodeURIComponent(username)}`
        const resolved = await soundcloudGet<ScResolveUser>(
          token,
          `${SOUNDCLOUD_API}/resolve?url=${encodeURIComponent(profileUrl)}`,
        )
        if (resolved.kind && resolved.kind !== 'user') {
          return reply.status(422).send({ error: 'That link is not a SoundCloud profile' })
        }
        const collection = await soundcloudCollect<
          ScTrack & { download_url?: string | null; created_at?: string | null }
        >(
          token,
          `${SOUNDCLOUD_API}/users/${resolved.id}/tracks?limit=50&linked_partitioning=true&access=playable,preview,blocked`,
          3,
        )
        return reply.send({ tracks: mapDownloadableTracks(collection) })
      } catch (err) {
        if (err instanceof SoundcloudApiError) {
          if (err.status === 401 && row?.soundcloudAccessTokenEnc) {
            await fastify.prisma.user.update({
              where: { id: user.id },
              data: { soundcloudAccessTokenEnc: null },
            })
            return reply
              .status(401)
              .send({ error: 'SoundCloud token expired — reconnect', code: PROVIDER_TOKEN_EXPIRED })
          }
          return reply.status(err.status === 404 ? 404 : 502).send({ error: err.message })
        }
        throw err
      }
    },
  )

  // GET /api/me/soundcloud/tracks — list connected user's downloadable tracks
  fastify.get(
    '/api/me/soundcloud/tracks',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['imports'],
        summary: "List the caller's downloadable SoundCloud tracks",
        description:
          "Up to 50 of the connected account's own tracks, only those SoundCloud lets us download. 403 when not connected; 401 when the stored token has expired (the connection is cleared, reconnect).",
        response: openApiResponse(SoundcloudTrackListSchema, 'SoundcloudTrackList'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const row = await fastify.prisma.user.findUnique({
        where: { id: user.id },
        select: { soundcloudAccessTokenEnc: true },
      })
      if (!row?.soundcloudAccessTokenEnc) {
        return reply
          .status(403)
          .send({ error: 'SoundCloud account not connected', code: PROVIDER_NOT_CONNECTED })
      }

      const token = decryptStreamKey(row.soundcloudAccessTokenEnc)

      // Fetch user's own tracks from SoundCloud API v2
      const scRes = await fetch(
        'https://api.soundcloud.com/me/tracks?limit=50&access=playable,preview,blocked&linked_partitioning=true',
        { headers: { Authorization: `OAuth ${token}`, Accept: 'application/json; charset=utf-8' } },
      )

      if (!scRes.ok) {
        if (scRes.status === 401) {
          // Token expired — clear it
          await fastify.prisma.user.update({
            where: { id: user.id },
            data: { soundcloudAccessTokenEnc: null },
          })
          return reply
            .status(401)
            .send({ error: 'SoundCloud token expired — reconnect', code: PROVIDER_TOKEN_EXPIRED })
        }
        return reply.status(502).send({ error: 'SoundCloud API unavailable' })
      }

      const data = (await scRes.json()) as {
        collection?: Array<{
          id: number
          title: string
          duration: number
          download_url?: string
          downloadable?: boolean
          artwork_url?: string
          created_at: string
        }>
      }

      const tracks = (data.collection ?? [])
        .filter((t) => t.downloadable && t.download_url)
        .map((t) => ({
          id: String(t.id),
          title: t.title,
          durationMs: t.duration,
          artworkUrl: t.artwork_url ?? null,
          downloadable: Boolean(t.downloadable),
          createdAt: t.created_at,
        }))

      return reply.send({ tracks })
    },
  )

  // POST /api/me/soundcloud/import — queue selected tracks for server-side download + transcode
  fastify.post(
    '/api/me/soundcloud/import',
    {
      ...handlerValidatedBody,
      preHandler: requireAuth,
      schema: {
        body: openApiBody(SoundcloudImportRequestSchema, 'SoundcloudImportRequest'),
        tags: ['imports'],
        summary: 'Queue SoundCloud tracks for import',
        description:
          "Queue up to 20 of the caller's SoundCloud tracks for server-side download into the archive. Answers 202 with one cloud-import job per track; poll GET /api/me/cloud-import/jobs.",
        response: openApiResponses([
          { status: 202, schema: SoundcloudImportResponseSchema, name: 'SoundcloudImportResponse' },
        ]),
      },
    },
    async (request, reply) => {
      const parsed = SoundcloudImportRequestSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({
          error: 'Validation error',
          issues: parsed.error.issues.map((i) => ({ path: i.path, message: i.message })),
        })
      }

      const user = request.sessionUser!
      const uploadBanError = await restrictionErrorMessage(fastify.prisma, user.id, 'UPLOAD')
      if (uploadBanError) return reply.status(403).send({ error: uploadBanError })

      const row = await fastify.prisma.user.findUnique({
        where: { id: user.id },
        select: { soundcloudAccessTokenEnc: true },
      })
      if (!row?.soundcloudAccessTokenEnc) {
        return reply
          .status(403)
          .send({ error: 'SoundCloud account not connected', code: PROVIDER_NOT_CONNECTED })
      }

      const imports = []
      for (const track of parsed.data.tracks) {
        const job = await fastify.prisma.cloudImportJob.create({
          data: {
            userId: user.id,
            source: 'SOUNDCLOUD',
            externalFileId: track.trackId,
            fileName: track.title,
            status: 'QUEUED',
          },
        })
        await enqueueCloudImportSoundcloud(job.id)
        imports.push({ cloudImportJobId: job.id, status: 'queued' as const })
      }

      return reply.status(202).send({ imports })
    },
  )
}

export default soundcloudRoutes
