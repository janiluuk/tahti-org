// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

// The plugin marketplace for import/export sources and fingerprinting
// providers — see packages/shared/src/integration-providers.ts for the
// registry. OAuth-based providers (Mixcloud/SoundCloud/Google Drive-style)
// keep using their existing connect/disconnect routes; this only manages
// API-key-style credentials.

import type { FastifyPluginAsync } from 'fastify'
import {
  INTEGRATION_PROVIDERS,
  InstallIntegrationSchema,
  IntegrationListResponseSchema,
  IntegrationSlugParamSchema,
  findIntegrationProvider,
  openApiNoContentResponse,
  openApiBody,
  openApiResponse,
  parseRouteParams,
} from '@tahti/shared'
import { removeUserIntegrationCredential, upsertUserIntegrationCredential } from '@tahti/db'
import { requireAuth } from '../../plugins/auth.js'
import { getIntegrationInstaller } from '../../lib/integration-installers.js'
import { handlerValidatedBody } from '../../lib/handler-validated-body.js'

function zodError(
  reply: { status: (n: number) => { send: (b: unknown) => unknown } },
  err: { issues: Array<{ message?: string }> },
) {
  return reply.status(400).send({ error: err.issues[0]?.message ?? 'Invalid request body' })
}

// User columns read to determine OAuth "connected?" state — must cover every
// oauthStatusField in the registry.
const OAUTH_STATUS_SELECT = {
  soundcloudAccessTokenEnc: true,
  googleDriveAccessTokenEnc: true,
} as const

const meIntegrationsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/me/integrations',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['integrations'],
        summary: 'List integration install/connect state',
        description:
          'Marketplace install/connect flags for import, export, fingerprint and scrobble providers. Secrets are never returned. OAuth providers (SoundCloud, Drive, …) still connect on their own routes.',
        response: openApiResponse(IntegrationListResponseSchema, 'IntegrationList'),
      },
    },
    async (request, reply) => {
      const userId = request.sessionUser!.id

      const [user, credentials] = await Promise.all([
        fastify.prisma.user.findUnique({ where: { id: userId }, select: OAUTH_STATUS_SELECT }),
        fastify.prisma.integrationCredential.findMany({
          where: { userId, enabled: true },
          select: { providerSlug: true },
        }),
      ])
      const installedSlugs = new Set(credentials.map((c) => c.providerSlug))
      const oauthColumns: Record<string, unknown> = user ?? {}

      const integrations = INTEGRATION_PROVIDERS.map((provider) => ({
        slug: provider.slug,
        name: provider.name,
        description: provider.description,
        scope: provider.scope,
        authKind: provider.authKind,
        installed: provider.authKind === 'API_KEY' && installedSlugs.has(provider.slug),
        connected:
          provider.authKind === 'OAUTH' &&
          (provider.oauthStatusField
            ? Boolean(oauthColumns[provider.oauthStatusField])
            : installedSlugs.has(provider.slug)),
      }))

      return reply.send({ integrations })
    },
  )

  fastify.post(
    '/api/me/integrations/:slug/install',
    {
      ...handlerValidatedBody,
      preHandler: requireAuth,
      schema: {
        body: openApiBody(InstallIntegrationSchema, 'InstallIntegration'),
        tags: ['integrations'],
        summary: 'Install or update API-key integration credentials',
        description:
          'Saves encrypted field map for an API_KEY provider. Answers 204. OAuth providers (with a User token column) 400 — use their connect flow instead. JSON body `{ fields: { … } }` is validated in the handler, not by Fastify AJV.',
        response: openApiNoContentResponse(),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(IntegrationSlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })

      const provider = findIntegrationProvider(routeParams.slug)
      if (!provider) return reply.status(404).send({ error: 'Unknown integration' })
      if (provider.authKind === 'OAUTH') {
        return reply
          .status(400)
          .send({ error: 'This integration connects via OAuth — use its connect flow instead' })
      }

      const parsed = InstallIntegrationSchema.safeParse(request.body)
      if (!parsed.success) return zodError(reply, parsed.error)

      const expectedKeys = new Set((provider.fields ?? []).map((f) => f.key))
      const givenKeys = Object.keys(parsed.data.fields)
      const unknownKey = givenKeys.find((k) => !expectedKeys.has(k))
      if (unknownKey) {
        return reply.status(400).send({ error: `Unexpected field: ${unknownKey}` })
      }
      const missingKey = [...expectedKeys].find((k) => !parsed.data.fields[k]?.trim())
      if (missingKey) {
        return reply.status(400).send({ error: `Missing field: ${missingKey}` })
      }

      let fieldsToStore = parsed.data.fields
      const installer = getIntegrationInstaller(provider.slug)
      if (installer) {
        const result = await installer(parsed.data.fields)
        if ('error' in result) return reply.status(400).send({ error: result.error })
        fieldsToStore = result.fields
      }

      await upsertUserIntegrationCredential(
        fastify.prisma,
        request.sessionUser!.id,
        provider.slug,
        fieldsToStore,
      )
      return reply.status(204).send()
    },
  )

  fastify.delete(
    '/api/me/integrations/:slug',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['integrations'],
        summary: 'Uninstall integration credentials',
        description:
          'Removes the stored credential row. Answers 204. OAuth providers that store a User column 400 — use their disconnect flow. Last.fm uninstalls here (credential-store OAuth).',
        response: openApiNoContentResponse(),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(IntegrationSlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })

      const provider = findIntegrationProvider(routeParams.slug)
      if (!provider) return reply.status(404).send({ error: 'Unknown integration' })
      // OAuth providers that store a User column still disconnect on their own
      // route. Credential-store OAuth (e.g. Last.fm) uninstalls here.
      if (provider.authKind === 'OAUTH' && provider.oauthStatusField) {
        return reply
          .status(400)
          .send({ error: 'This integration connects via OAuth — use its disconnect flow instead' })
      }

      await removeUserIntegrationCredential(fastify.prisma, request.sessionUser!.id, provider.slug)
      return reply.status(204).send()
    },
  )
}

export default meIntegrationsRoutes
