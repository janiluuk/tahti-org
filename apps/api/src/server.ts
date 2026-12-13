// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import formbody from '@fastify/formbody'
import sensible from '@fastify/sensible'
import swagger from '@fastify/swagger'
import swaggerUi from '@fastify/swagger-ui'
import basicAuth from '@fastify/basic-auth'
import dbPlugin from './plugins/db.js'
import authPlugin from './plugins/auth.js'
import csrfPlugin from './plugins/csrf.js'
import { registerAllRoutes } from './register-routes/index.js'
import { addDefaultOpenApiTags } from './lib/openapi-default-tags.js'
import { TRUSTED_PROXY_ADDRESSES } from './lib/trusted-proxies.js'
import rateLimitPlugin from './plugins/rate-limit.js'
import requestLogPlugin from './plugins/request-log.js'
import publicCachePlugin from './plugins/public-cache.js'
import corsPlugin from './plugins/cors.js'
import { apiLoggerConfig } from './lib/logger.js'
import { config } from './config.js'
import {
  ApiStatusResponseSchema,
  AuthLoginResponseSchema,
  AuthMessageResponseSchema,
  AuthRegisterResponseSchema,
  BillingPortalUrlResponseSchema,
  BroadcastUsageResponseSchema,
  ChannelEmbedViewSchema,
  ChannelProgrammeViewSchema,
  ChatAnnouncementListSchema,
  ChatOkResponseSchema,
  ChatPresenceResponseSchema,
  ChatTokenOnlyResponseSchema,
  ChatTokenResponseSchema,
  ChannelEgressResponseSchema,
  ChannelFunnelResponseSchema,
  ChannelLiveStatsResponseSchema,
  ChannelScheduleViewSchema,
  SoundBulkConflictSchema,
  SoundBulkDeleteResultSchema,
  SoundBulkDeleteSchema,
  SoundBulkPatchResultSchema,
  SoundBulkPatchSchema,
  SoundCoversBackfillResultSchema,
  SoundErrorMessageSchema,
  SoundFacetsSchema,
  SoundIdsSchema,
  SoundListPageSchema,
  SoundListResponseSchema,
  SoundListSchema,
  SoundStatsSchema,
  AuthMeResponseSchema,
  ChannelSoundsResponseSchema,
  CollectionPublicViewSchema,
  CompleteUploadResponseSchema,
  DownloadGateItemDetailResponseSchema,
  DownloadGateStatsResponseSchema,
  DownloadGateStatusSchema,
  DownloadUrlResponseSchema,
  FanConnectOnboardResponseSchema,
  FanConnectStatusResponseSchema,
  FanSubActivatedResponseSchema,
  FanSubCancelResponseSchema,
  FanSubCheckoutUrlResponseSchema,
  FanSubSubscriptionListSchema,
  FanSubPayoutsDashboardSchema,
  FanTiersPublicResponseSchema,
  HealthResponseSchema,
  IcecastPassRotateResponseSchema,
  EmbedTrackPlaySchema,
  MembershipCheckoutResponseSchema,
  MembershipStatusResponseSchema,
  GovernanceMemberListSchema,
  GrantPreviewResponseSchema,
  LedgerEntryCreatedSchema,
  LedgerEntryListSchema,
  MeGrantListSchema,
  MeReleaseDetailSchema,
  MeReleaseListSchema,
  MotionDetailSchema,
  MotionRefResponseSchema,
  MetaStreamOptResponseSchema,
  MotionListSchema,
  OEmbedResponseSchema,
  NewsletterDraftListSchema,
  NewsletterDraftViewSchema,
  NewsletterSubscriberStatsSchema,
  NewsletterSubscribeStatusSchema,
  PrepareUploadResponseSchema,
  ProfileFieldsSchema,
  PublicProfileViewSchema,
  RadioNowPlayingSchema,
  ReleaseCatalogViewSchema,
  ReleaseEmbedViewSchema,
  RepostAckResponseSchema,
  RtmpStreamKeyRevealSchema,
  RtmpTargetListSchema,
  RtmpTargetViewSchema,
  ApiTokenListSchema,
  ApiTokenCreatedSchema,
  AdminDiscordBotSettingsSchema,
  UpdateDiscordBotSettingsSchema,
  InternalDiscordBotCredentialsSchema,
  SmartLinkViewSchema,
  StreamKeyRotateResponseSchema,
  StreamSettingsResponseSchema,
  TransparencyCategoriesResponseSchema,
  TransparencyGrantReportSchema,
  TransparencyMonthlyRollupListSchema,
  TransparencyYtdResponseSchema,
  PublicChannelViewSchema,
  VenueBroadcastCalendarSchema,
  VenueDirectoryListSchema,
  VenuePublicProfileSchema,
  VoteCastResponseSchema,
  zodOpenApiComponents,
} from '@tahti/shared'

export interface BuildOptions {
  logger?: boolean | object
}

export async function buildApp(opts: BuildOptions = {}) {
  const fastify = Fastify({
    logger: apiLoggerConfig(opts.logger),
    // SEC-014: never trust the whole X-Forwarded-For chain (`true` took its
    // left-most, client-supplied entry). Production has more than one proxy
    // hop on the LAN (tahti.live → NPM → SPA nginx → api.tahti.live → NPM →
    // API), so trusting only the nearest hop made every visitor look like the
    // NPM host. Trusting loopback, link-local and private addresses walks the
    // chain from the right past our own proxies and stops at the first public
    // address, which only the outermost proxy wrote.
    trustProxy: TRUSTED_PROXY_ADDRESSES,
  })

  // Browser CORS — must be registered before routes so it also covers
  // OPTIONS preflights for paths with no explicit OPTIONS handler.
  await fastify.register(corsPlugin)

  // SEC-001: ingest + internal callbacks must not be reachable from the public internet.
  // SEC-007: /api/chat/message is Centrifugo's publish-proxy webhook (infra/centrifugo.json
  // "publish_proxy_name": "chat_publish") — Centrifugo always calls it over the internal Docker
  // network, so it belongs in the same trust boundary as /internal/* even though its path
  // doesn't start with that prefix. Previously reachable by anyone who could reach the API.
  fastify.addHook('onRequest', async (request, reply) => {
    const path = request.url.split('?')[0] ?? ''
    if (!path.startsWith('/internal/') && path !== '/api/chat/message') return
    const { isTrustedInternalRequest } = await import('./lib/internal-request.js')
    if (!isTrustedInternalRequest(request)) {
      return reply.status(403).send('forbidden')
    }
  })

  // OpenAPI / Swagger (versioned; built on every startup, served at /docs)
  await fastify.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'Tahti API',
        version: '1',
        description:
          'Tahti ry broadcasting platform API. AGPL-3.0 licensed. Source: https://github.com/tahtiapp/tahti. Public docs: GET / (Scalar) · GET /api/openapi.json',
        contact: { name: 'Tahti ry', url: 'https://tahti.live' },
        license: { name: 'AGPL-3.0', url: 'https://www.gnu.org/licenses/agpl-3.0.html' },
      },
      servers: [
        { url: config.apiUrl, description: 'This environment' },
        { url: 'https://api.tahti.live', description: 'Production' },
        { url: 'http://localhost:3001', description: 'Local development' },
      ],
      components: {
        securitySchemes: {
          sessionCookie: {
            type: 'apiKey',
            in: 'cookie',
            name: config.sessionCookieName,
            description: 'Session cookie issued by POST /api/auth/login',
          },
          apiToken: {
            type: 'http',
            scheme: 'bearer',
            description:
              'Personal API token, generated at /dashboard/settings/api (POST /api/me/api-tokens). Read-only tokens may only call GET/HEAD/OPTIONS.',
          },
        },
        schemas: zodOpenApiComponents({
          ChannelEgress: ChannelEgressResponseSchema,
          ChannelLiveStats: ChannelLiveStatsResponseSchema,
          ChannelFunnel: ChannelFunnelResponseSchema,
          DownloadGateStats: DownloadGateStatsResponseSchema,
          DownloadGateItemDetail: DownloadGateItemDetailResponseSchema,
          DownloadUrl: DownloadUrlResponseSchema,
          DownloadGateStatus: DownloadGateStatusSchema,
          TransparencyYtd: TransparencyYtdResponseSchema,
          TransparencyGrantReport: TransparencyGrantReportSchema,
          TransparencyMonthlyRollupList: TransparencyMonthlyRollupListSchema,
          TransparencyCategories: TransparencyCategoriesResponseSchema,
          ChannelSchedule: ChannelScheduleViewSchema,
          GrantPreview: GrantPreviewResponseSchema,
          BroadcastUsage: BroadcastUsageResponseSchema,
          PublicChannel: PublicChannelViewSchema,
          PublicProfile: PublicProfileViewSchema,
          SmartLink: SmartLinkViewSchema,
          FanTiersPublic: FanTiersPublicResponseSchema,
          GovernanceMembers: GovernanceMemberListSchema,
          MotionList: MotionListSchema,
          MotionDetail: MotionDetailSchema,
          CollectionPublic: CollectionPublicViewSchema,
          SoundList: SoundListSchema,
          SoundListPage: SoundListPageSchema,
          SoundListResponse: SoundListResponseSchema,
          SoundIds: SoundIdsSchema,
          SoundFacets: SoundFacetsSchema,
          SoundStats: SoundStatsSchema,
          SoundBulkDelete: SoundBulkDeleteSchema,
          SoundBulkPatch: SoundBulkPatchSchema,
          SoundBulkDeleteResult: SoundBulkDeleteResultSchema,
          SoundBulkPatchResult: SoundBulkPatchResultSchema,
          SoundBulkConflict: SoundBulkConflictSchema,
          SoundErrorMessage: SoundErrorMessageSchema,
          SoundCoversBackfillResult: SoundCoversBackfillResultSchema,
          ChannelSounds: ChannelSoundsResponseSchema,
          AuthMe: AuthMeResponseSchema,
          PrepareUpload: PrepareUploadResponseSchema,
          CompleteUpload: CompleteUploadResponseSchema,
          ProfileFields: ProfileFieldsSchema,
          MetaStreamOpt: MetaStreamOptResponseSchema,
          NewsletterSubscriberStats: NewsletterSubscriberStatsSchema,
          NewsletterSubscribeStatus: NewsletterSubscribeStatusSchema,
          NewsletterDraftList: NewsletterDraftListSchema,
          NewsletterDraft: NewsletterDraftViewSchema,
          RepostAck: RepostAckResponseSchema,
          ApiStatus: ApiStatusResponseSchema,
          RadioNowPlaying: RadioNowPlayingSchema,
          ChannelProgramme: ChannelProgrammeViewSchema,
          StreamSettings: StreamSettingsResponseSchema,
          StreamKeyRotate: StreamKeyRotateResponseSchema,
          IcecastPassRotate: IcecastPassRotateResponseSchema,
          MembershipStatus: MembershipStatusResponseSchema,
          MembershipCheckout: MembershipCheckoutResponseSchema,
          BillingPortalUrl: BillingPortalUrlResponseSchema,
          FanSubCheckoutUrl: FanSubCheckoutUrlResponseSchema,
          FanSubActivated: FanSubActivatedResponseSchema,
          FanSubSubscriptionList: FanSubSubscriptionListSchema,
          FanSubCancel: FanSubCancelResponseSchema,
          FanConnectStatus: FanConnectStatusResponseSchema,
          FanConnectOnboard: FanConnectOnboardResponseSchema,
          VenueDirectoryList: VenueDirectoryListSchema,
          VenuePublicProfile: VenuePublicProfileSchema,
          VenueBroadcastCalendar: VenueBroadcastCalendarSchema,
          AuthLogin: AuthLoginResponseSchema,
          AuthRegister: AuthRegisterResponseSchema,
          AuthMessage: AuthMessageResponseSchema,
          Health: HealthResponseSchema,
          ChatToken: ChatTokenResponseSchema,
          ChatTokenOnly: ChatTokenOnlyResponseSchema,
          ChatOk: ChatOkResponseSchema,
          ChatPresence: ChatPresenceResponseSchema,
          ChatAnnouncementList: ChatAnnouncementListSchema,
          MotionRef: MotionRefResponseSchema,
          VoteCast: VoteCastResponseSchema,
          LedgerEntryCreated: LedgerEntryCreatedSchema,
          LedgerEntryList: LedgerEntryListSchema,
          MeReleaseList: MeReleaseListSchema,
          MeReleaseDetail: MeReleaseDetailSchema,
          ReleaseCatalog: ReleaseCatalogViewSchema,
          RtmpTargetList: RtmpTargetListSchema,
          RtmpTarget: RtmpTargetViewSchema,
          RtmpStreamKeyReveal: RtmpStreamKeyRevealSchema,
          FanSubPayoutsDashboard: FanSubPayoutsDashboardSchema,
          MeGrantList: MeGrantListSchema,
          OEmbed: OEmbedResponseSchema,
          ReleaseEmbed: ReleaseEmbedViewSchema,
          ChannelEmbed: ChannelEmbedViewSchema,
          EmbedTrackPlay: EmbedTrackPlaySchema,
          ApiTokenList: ApiTokenListSchema,
          ApiTokenCreated: ApiTokenCreatedSchema,
          AdminDiscordBotSettings: AdminDiscordBotSettingsSchema,
          UpdateDiscordBotSettings: UpdateDiscordBotSettingsSchema,
          InternalDiscordBotCredentials: InternalDiscordBotCredentialsSchema,
        }),
      },
      tags: [
        { name: 'auth', description: 'Authentication and session management' },
        { name: 'channel', description: 'Channel + sound management' },
        { name: 'chat', description: 'Live chat (Centrifugo)' },
        { name: 'releases', description: 'Release catalogue and smart links' },
        {
          name: 'listening-parties',
          description: 'Scheduled album plays with shared timing, liner notes and chat',
        },
        { name: 'downloads', description: 'Public downloads with anti-fraud' },
        { name: 'newsletter', description: 'Fan newsletter system' },
        { name: 'fansubs', description: 'Fan-to-artist subscriptions' },
        { name: 'governance', description: 'Member governance and motions' },
        { name: 'transparency', description: 'Public transparency ledger' },
        { name: 'venues', description: 'Venue directory and iCalendar feeds' },
        { name: 'radio', description: 'Tahti Radio meta-stream' },
        { name: 'settings', description: 'Account settings, incl. personal API tokens' },
        { name: 'admin', description: 'Board / admin endpoints' },
        {
          name: 'imports',
          description:
            'Import providers (Google Drive, SoundCloud, Spotify, hearthis, Mixcloud embed, upload, stash)',
        },
        { name: 'integrations', description: 'Per-user integration credentials' },
        { name: 'addons', description: 'Channel / homepage add-on widgets' },
        { name: 'webhooks', description: 'Provider webhooks (Stripe, export, email)' },
        { name: 'jam', description: 'Listening jam sessions' },
        { name: 'discover', description: 'Public catalog / track discovery' },
        { name: 'internet-radio', description: 'Board-curated internet radio presets' },
        { name: 'engagement', description: 'Likes, follows, listen events' },
        { name: 'comments', description: 'Track and channel comments' },
        { name: 'messages', description: 'Direct messages' },
        { name: 'blocks', description: 'User block list' },
        { name: 'mcp', description: 'Model Context Protocol tools' },
        { name: 'internal', description: 'Service-to-service (INTERNAL_SECRET)' },
        { name: 'collections', description: 'Collaborative collections / playlists' },
        { name: 'support', description: 'Support tickets and beta apply' },
        { name: 'themes', description: 'Theme gallery and installs' },
        { name: 'stats', description: 'Listener and channel stats' },
        { name: 'ops', description: 'Ops metrics' },
        { name: 'mentions', description: 'Profile mentions' },
        { name: 'compliance', description: 'Source disclosure and version' },
        { name: 'reports', description: 'Content reports' },
      ],
    },
  })

  // Swagger UI with HTTP Basic Auth guard (ops-only)
  await fastify.register(basicAuth, {
    validate(username, password, _req, _reply, done) {
      if (username === config.swagger.docsUser && password === config.swagger.docsPass)
        return done()
      return done(new Error('Unauthorized'))
    },
    authenticate: { realm: 'Tahti API docs' },
  })

  // Guard /docs/* before registering swagger-ui so its routes inherit the hook
  fastify.addHook('onRequest', async (request, reply) => {
    if (!request.url.startsWith('/docs')) return
    await new Promise<void>((resolve, reject) =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (fastify.basicAuth as any)(request, reply, (err?: Error) => (err ? reject(err) : resolve())),
    )
  })

  await fastify.register(swaggerUi, {
    routePrefix: '/docs',
    uiConfig: { docExpansion: 'list', deepLinking: true },
    transformSpecificationClone: true,
    logLevel: 'warn',
  })

  // Plugins
  await fastify.register(cookie)
  await fastify.register(formbody)
  await fastify.register(sensible)
  await fastify.register(requestLogPlugin)
  await fastify.register(dbPlugin)
  await fastify.register(authPlugin)
  await fastify.register(csrfPlugin)
  await fastify.register(rateLimitPlugin)
  await fastify.register(publicCachePlugin)

  // Add Source-Code header for AGPL §13 compliance
  fastify.addHook('onSend', async (_request, reply) => {
    reply.header('Source-Code', config.sourceRepoUrl)
  })

  addDefaultOpenApiTags(fastify)
  await registerAllRoutes(fastify)

  return fastify
}
