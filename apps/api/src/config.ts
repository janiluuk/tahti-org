// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { readSecret } from './lib/read-secret.js'

const docsPass = readSecret('DOCS_PASS', 'DOCS_PASS_FILE', 'changeme')
if (process.env.NODE_ENV === 'production' && docsPass === 'changeme') {
  console.warn(
    '[config] DOCS_PASS is default "changeme" — set DOCS_PASS or DOCS_PASS_FILE in production',
  )
}

const smtpHost = process.env.SMTP_HOST ?? 'localhost'
if (process.env.NODE_ENV === 'production' && smtpHost === 'mailhog') {
  console.warn(
    '[config] SMTP_HOST is mailhog — outbound mail is captured locally only. For the vimage lab stack, relay via vimage6 (192.168.2.105); see infra/stack.env.vimage.example.',
  )
}

const sessionSecret = process.env.SESSION_SECRET ?? 'dev-session-secret-do-not-use-in-prod'
if (
  process.env.NODE_ENV === 'production' &&
  sessionSecret === 'dev-session-secret-do-not-use-in-prod'
) {
  console.warn(
    '[config] SESSION_SECRET is the default dev value — set SESSION_SECRET in production',
  )
}

const internalSecret = process.env.INTERNAL_SECRET ?? 'dev-internal-secret-change-in-prod'
if (
  process.env.NODE_ENV === 'production' &&
  internalSecret === 'dev-internal-secret-change-in-prod'
) {
  console.warn(
    '[config] INTERNAL_SECRET is the default dev value — set INTERNAL_SECRET in production',
  )
}

/** `off` (default): no CSRF cookie, header or check. `report`: issue the
 * token and log unsafe cookie-session requests without it. `enforce`: also
 * answer them 403. Turn on `enforce` only once every web build in use sends
 * `X-CSRF-Token`. */
export type CsrfMode = 'off' | 'report' | 'enforce'

export function parseCsrfMode(value: string | undefined): CsrfMode {
  const mode = value?.trim().toLowerCase()
  return mode === 'report' || mode === 'enforce' ? mode : 'off'
}

/** Shared parent domain the session cookie used before the host-only default. */
export const LEGACY_SESSION_COOKIE_DOMAIN = '.tahti.live'

/** The session cookie is host-only (no `Domain`) unless `SESSION_COOKIE_DOMAIN`
 * names a parent domain such as `.tahti.live`. `host` or empty also mean
 * host-only. */
export function parseSessionCookieDomain(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const domain = value.trim()
  return domain === '' || domain.toLowerCase() === 'host' ? undefined : domain
}

/** Domain to expire stale shared cookies on after the switch to host-only. */
export function legacySessionCookieDomainFor(
  sessionCookieDomain: string | undefined,
  isProd: boolean,
): string | undefined {
  return isProd && sessionCookieDomain === undefined ? LEGACY_SESSION_COOKIE_DOMAIN : undefined
}

/** Unset or empty: every allowed origin gets credentialed CORS. */
export function parseOriginList(value: string | undefined): string[] | null {
  const origins = (value ?? '')
    .split(',')
    .map((origin) => origin.trim().replace(/\/$/, ''))
    .filter(Boolean)
  return origins.length > 0 ? origins : null
}

const jwtAccessSecret = process.env.JWT_ACCESS_SECRET ?? sessionSecret
if (
  process.env.NODE_ENV === 'production' &&
  (!process.env.JWT_ACCESS_SECRET || process.env.JWT_ACCESS_SECRET === sessionSecret)
) {
  console.warn(
    '[config] JWT_ACCESS_SECRET unset — falling back to SESSION_SECRET. Set JWT_ACCESS_SECRET in production.',
  )
}

const centrifugoJwtSecret = process.env.CENTRIFUGO_JWT_SECRET ?? 'dev_secret_do_not_use_in_prod'
if (
  process.env.NODE_ENV === 'production' &&
  centrifugoJwtSecret === 'dev_secret_do_not_use_in_prod'
) {
  console.warn(
    '[config] CENTRIFUGO_JWT_SECRET is the default dev value — set CENTRIFUGO_JWT_SECRET in production',
  )
}

const rtmpKeyEncKey =
  process.env.RTMP_KEY_ENC_KEY ?? 'dev0000000000000000000000000000000000000000000000000000000000000'
if (process.env.NODE_ENV === 'production' && rtmpKeyEncKey.startsWith('dev0000')) {
  console.warn(
    '[config] RTMP_KEY_ENC_KEY is the default dev value — set RTMP_KEY_ENC_KEY in production',
  )
}

const hcaptchaSecret = process.env.HCAPTCHA_SECRET ?? 'dev'
const metricsToken = process.env.METRICS_TOKEN?.trim() ?? ''

const minioSecretKey = readSecret('MINIO_SECRET_KEY', 'MINIO_SECRET_KEY_FILE', 'tahti_dev_secret')
const r2SecretAccessKey = readSecret('R2_SECRET_ACCESS_KEY', 'R2_SECRET_ACCESS_KEY_FILE', '')

/** SEC-005: refuse boot in production when critical secrets retain dev defaults. */
function assertProductionSecrets(): void {
  if (process.env.NODE_ENV !== 'production') return
  const missing: string[] = []
  if (internalSecret === 'dev-internal-secret-change-in-prod') missing.push('INTERNAL_SECRET')
  if (docsPass === 'changeme') missing.push('DOCS_PASS')
  if (!hcaptchaSecret || hcaptchaSecret === 'dev') missing.push('HCAPTCHA_SECRET')
  if (minioSecretKey === 'tahti_dev_secret') missing.push('MINIO_SECRET_KEY')
  if (missing.length > 0) {
    console.error(`[config] Refusing to start in production — set: ${missing.join(', ')}`)
    process.exit(1)
  }
}
assertProductionSecrets()

const sessionCookieDomain = parseSessionCookieDomain(process.env.SESSION_COOKIE_DOMAIN)

export const config = {
  nodeEnv: (process.env.NODE_ENV ?? 'development') as 'development' | 'test' | 'production',
  port: parseInt(process.env.PORT ?? '3001', 10),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://tahti:tahti_dev@localhost:5432/tahti',
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
  /** Per-command Redis timeout. Normal commands answer in well under 1ms; the
   * node-redis default of 5s let a disk-stalled Redis hold requests for tens of
   * seconds (several sequential commands per request). */
  redisCommandTimeoutMs: parseInt(process.env.REDIS_COMMAND_TIMEOUT_MS ?? '500', 10),
  /** After a Redis timeout, cache and rate-limit paths skip Redis for this long. */
  redisSlowBypassMs: parseInt(process.env.REDIS_SLOW_BYPASS_MS ?? '5000', 10),
  /** How long /health, /metrics and /api/v1/status reuse one dependency probe. */
  healthCheckCacheMs: parseInt(process.env.HEALTH_CHECK_CACHE_MS ?? '5000', 10),
  /** How long the admin dashboard's costly panels (queues, cron runs, system
   * health) reuse one result. 0 turns the cache off, the default under test. */
  adminStatsCacheSec: parseInt(
    process.env.ADMIN_STATS_CACHE_SEC ?? (process.env.NODE_ENV === 'test' ? '0' : '20'),
    10,
  ),
  /** How long /metrics reuses the platform and listen aggregates. The gauges
   * are daily or 24 h windows, while Prometheus scrapes every 15 s. */
  metricsCacheSec: parseInt(
    process.env.METRICS_CACHE_SEC ?? (process.env.NODE_ENV === 'test' ? '0' : '60'),
    10,
  ),
  sessionSecret,
  sessionCookieName: 'tahti_session',
  sessionMaxAgeSec: 30 * 24 * 60 * 60, // 30 days
  // Host-only by default everywhere (settled 2026-12-03). Set
  // SESSION_COOKIE_DOMAIN=.tahti.live to share the session with every
  // <slug>.tahti.live subdomain again.
  sessionCookieDomain,
  legacySessionCookieDomain: legacySessionCookieDomainFor(
    sessionCookieDomain,
    process.env.NODE_ENV === 'production',
  ),
  csrfProtection: parseCsrfMode(process.env.CSRF_PROTECTION),
  csrfCookieName: 'tahti_csrf',
  /** Origins allowed credentialed CORS; null keeps every `isAllowedOrigin`. */
  corsCredentialedOrigins: parseOriginList(process.env.CORS_CREDENTIALED_ORIGINS),
  jwtAccessSecret,
  accessTokenTtlSec: parseInt(process.env.ACCESS_TOKEN_TTL_SEC ?? String(15 * 60), 10),
  refreshTokenTtlSec: parseInt(process.env.REFRESH_TOKEN_TTL_SEC ?? String(60 * 24 * 60 * 60), 10),
  refreshTokenAbsoluteCapSec: parseInt(
    process.env.REFRESH_TOKEN_ABSOLUTE_CAP_SEC ?? String(365 * 24 * 60 * 60),
    10,
  ),
  refreshReuseGraceSec: parseInt(process.env.REFRESH_REUSE_GRACE_SEC ?? '30', 10),
  refreshCookieName: 'tahti_refresh',
  refreshCookiePath: '/api/auth/token',
  email: {
    host: smtpHost,
    port: parseInt(process.env.SMTP_PORT ?? '1025', 10),
    user: process.env.SMTP_USER ?? '',
    pass: readSecret('SMTP_PASS', 'SMTP_PASSWORD_FILE', ''),
    from: process.env.SMTP_FROM ?? 'Tahti <noreply@tahti.live>',
    supportInbox: process.env.SUPPORT_INBOX?.trim() || 'support@tahti.live',
    /** M13: shared secret for Postmark/SES bounce webhooks (`X-Tahti-Webhook-Secret`). */
    bounceWebhookSecret: process.env.EMAIL_BOUNCE_WEBHOOK_SECRET?.trim() ?? '',
    /** Shared support mailbox (IMAP). Empty host/user/pass = admin mail UI
     * reports unconfigured and returns empty lists (dev/CI). */
    imap: {
      host: process.env.SUPPORT_IMAP_HOST?.trim() ?? '',
      port: parseInt(process.env.SUPPORT_IMAP_PORT ?? '993', 10),
      user: process.env.SUPPORT_IMAP_USER?.trim() ?? '',
      pass: readSecret('SUPPORT_IMAP_PASS', 'SUPPORT_IMAP_PASSWORD_FILE', ''),
      tls: process.env.SUPPORT_IMAP_TLS !== '0',
      /** Certificate name when `host` is a LAN address, e.g. mail.tahti.live. */
      servername: process.env.SUPPORT_IMAP_SERVERNAME?.trim() ?? '',
    },
    /** username@tahti.live mailboxes for artists and board members. The
     * provisioner on the mailserver creates them; IMAP uses the support
     * mailbox's host, port and certificate name. Empty URL = unavailable. */
    personal: {
      domain: process.env.PERSONAL_MAIL_DOMAIN?.trim() || 'tahti.live',
      provisionUrl: process.env.PERSONAL_MAIL_PROVISION_URL?.trim() ?? '',
      provisionToken: readSecret(
        'PERSONAL_MAIL_PROVISION_TOKEN',
        'PERSONAL_MAIL_PROVISION_TOKEN_FILE',
        '',
      ),
      dailySendLimit: parseInt(process.env.PERSONAL_MAIL_DAILY_SEND_LIMIT?.trim() || '50', 10),
    },
  },
  appUrl: process.env.APP_URL ?? 'http://localhost:3000',
  apiUrl: process.env.API_URL ?? 'http://localhost:3001',
  releaseVersion: process.env.RELEASE_VERSION ?? process.env.npm_package_version ?? 'dev',
  sourceRepoUrl: 'https://github.com/tahtiapp/tahti',
  isProd: process.env.NODE_ENV === 'production',
  /** Filesystem path statfs'd for the admin storage panel's "local server disk" reading —
   * the same volume MinIO's hot cache lives on. Override in prod if the API container's
   * root isn't the volume you care about (e.g. a dedicated mount for MinIO's data dir). */
  storageDiskPath: process.env.STORAGE_DISK_PATH ?? '/',
  minio: {
    endpoint: process.env.MINIO_ENDPOINT ?? 'http://localhost:9000',
    /** Extra MinIO servers whose usage the admin Storage page shows next to
     * the main one: `id=Label=http://host:9000`, comma separated. */
    usageTargets:
      process.env.MINIO_USAGE_TARGETS ?? 'tahti-local=tahti.local=http://192.168.2.107:9000',
    accessKey: process.env.MINIO_ACCESS_KEY ?? 'tahti',
    secretKey: minioSecretKey,
    bucket: process.env.MINIO_BUCKET ?? 'tahti',
    /** Bucket for Postgres dumps (`pg/*.sql.gz`). See `scripts/backup.sh`. */
    backupsBucket: process.env.MINIO_BACKUPS_BUCKET ?? 'backups',
    backupsPgPrefix: process.env.MINIO_BACKUPS_PG_PREFIX ?? 'pg/',
    publicEndpoint: process.env.MINIO_PUBLIC_ENDPOINT ?? 'http://localhost:9000',
    /** New covers of public collections upload under `public-collection-covers/` and are
     * served as plain public URLs. Turn on only once that prefix is anonymous-read
     * (infra compose grants it). Off: every cover is presigned as before. */
    publicCollectionCovers: process.env.MINIO_PUBLIC_COLLECTION_COVERS === '1',
  },
  // Cloudflare R2 — long-term per-user quota'd storage (see [[hosting-decisions]]:
  // approved 2026-07-29 as an exception to the no-Cloudflare policy, specifically
  // for storage). Not required to boot — `enabled` is false until credentials are
  // set, and the quota feature falls back to MinIO-only behavior until then.
  r2: {
    accountId: process.env.R2_ACCOUNT_ID ?? '',
    endpoint: process.env.R2_ENDPOINT ?? '',
    accessKeyId: process.env.R2_ACCESS_KEY_ID ?? '',
    secretAccessKey: r2SecretAccessKey,
    bucket: process.env.R2_BUCKET ?? 'tahti-user-storage',
    /** Cloudflare API token with Account Analytics Read, for the admin
     * storage usage page (GraphQL analytics). Separate from the S3 keys. */
    apiToken: process.env.R2_API_TOKEN ?? '',
    get enabled() {
      return Boolean(this.endpoint && this.accessKeyId && this.secretAccessKey)
    },
  },
  internalSecret,
  centrifugo: {
    apiUrl: process.env.CENTRIFUGO_API_URL ?? 'http://localhost:8000/api',
    apiKey: process.env.CENTRIFUGO_API_KEY ?? 'dev',
    jwtSecret: centrifugoJwtSecret,
  },
  orchestratorUrl: process.env.ORCHESTRATOR_URL ?? 'http://localhost:3003',
  hlsBaseUrl: process.env.HLS_BASE_URL ?? 'http://localhost:9000/hls-live',
  /**
   * When set, PRIVATE live playlist URLs the API hands the owner are signed
   * (nginx `secure_link` md5+expires). Unset keeps hide-by-URL only.
   * Getter so tests can flip `PRIVATE_HLS_SIGNING_SECRET` without reloading.
   */
  get privateHlsSigningSecret(): string | null {
    return process.env.PRIVATE_HLS_SIGNING_SECRET?.trim() || null
  },
  /** `live-streams` status check: LIVE channels whose HLS output in MinIO stopped updating. */
  liveStreamsCheck: {
    bucket: process.env.HLS_MINIO_BUCKET ?? 'hls-live',
    /** A variant playlist older than this counts as silent. */
    staleSec: parseInt(process.env.LIVE_STREAM_STALE_SECONDS ?? '60', 10),
    /** A broadcast younger than this may not have written its first playlist yet. */
    graceSec: parseInt(process.env.LIVE_STREAM_GRACE_SECONDS ?? '120', 10),
    cacheMs: parseInt(process.env.LIVE_STREAMS_CHECK_CACHE_MS ?? '30000', 10),
  },
  rtmpIngestHost: process.env.RTMP_INGEST_HOST ?? 'localhost',
  /** STREAM-003: comma-separated RTMP ingest hostnames for health-ranked failover. */
  rtmpIngestHosts: process.env.RTMP_INGEST_HOSTS ?? '',
  rtmpIngestHealthPort: parseInt(process.env.RTMP_INGEST_HEALTH_PORT ?? '8080', 10),
  rtmpIngestHealthPath: process.env.RTMP_INGEST_HEALTH_PATH ?? '/health',
  rtmpIngestHealthScheme: process.env.RTMP_INGEST_HEALTH_SCHEME ?? 'http',
  /** STREAM-003 / STREAM-007: comma-separated Icecast ingest hostnames (public URLs). */
  icecastIngestHosts: process.env.ICECAST_INGEST_HOSTS ?? '',
  /** Icecast health probe path (status JSON). */
  icecastIngestHealthPath: process.env.ICECAST_INGEST_HEALTH_PATH ?? '/status-json.xsl',
  /** Internal hostname:port for Liquidsoap pull and ops (e.g. icecast:8000). */
  icecastHost: process.env.ICECAST_HOST ?? 'localhost:8100',
  /** Loki already running on vimage6 (monitoring-loki, host-networked) — queried
   * server-to-server for the admin logs page. Confirmed live 2026-08-25, not
   * something this app deploys or owns. */
  lokiUrl: process.env.LOKI_URL ?? 'http://192.168.2.105:3100',
  /** Prometheus on vimage6 — queried server-to-server for contact-inbox
   * mail counts on the admin dashboard. Fail-open: the endpoint returns
   * zeros when Prometheus is unreachable. */
  promUrl: process.env.PROM_URL ?? 'http://192.168.2.105:9090',
  /** Public ingest URL shown in dashboard (e.g. https://ingest-icecast.tahti.live or http://localhost:8100). */
  icecastPublicUrl:
    process.env.ICECAST_PUBLIC_URL ??
    (process.env.ICECAST_HOST?.startsWith('http')
      ? process.env.ICECAST_HOST
      : `http://${process.env.ICECAST_HOST ?? 'localhost:8100'}`),
  /** Base URL Liquidsoap uses to pull live Icecast mounts (no trailing slash). */
  icecastBaseUrl:
    process.env.ICECAST_BASE_URL ??
    (process.env.ICECAST_HOST?.startsWith('http')
      ? process.env.ICECAST_HOST
      : `http://${process.env.ICECAST_HOST ?? 'localhost:8100'}`),
  rtmpKeyEncKey,
  hcaptchaSecret,
  /** SEC-009: optional bearer token for `/metrics` (production also allows private-network IPs). */
  metricsToken,
  stripe: {
    secretKey: process.env.STRIPE_SECRET_KEY ?? '',
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET ?? '',
    // When false (no key configured, e.g. dev/test), checkout flows activate
    // directly instead of redirecting to Stripe Checkout.
    enabled: !!process.env.STRIPE_SECRET_KEY,
  },
  membership: {
    priceCents: parseInt(process.env.MEMBERSHIP_PRICE_CENTS ?? '4000', 10),
  },
  distribution: {
    artistFeeCents: parseInt(process.env.DISTRIBUTION_FEE_CENTS ?? '800', 10),
    passThroughCents: parseInt(process.env.DISTRIBUTION_PASSTHROUGH_CENTS ?? '500', 10),
    studioIncludedPerYear: parseInt(process.env.STUDIO_INCLUDED_RELEASES_PER_YEAR ?? '12', 10),
  },
  download: {
    noCountCidrs: (process.env.DOWNLOAD_NO_COUNT_CIDRS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    trustOverrideIps: (process.env.DOWNLOAD_TRUST_OVERRIDE_IPS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    ratePerHour: parseInt(process.env.DOWNLOAD_RATE_PER_HOUR ?? '5', 10),
    ratePerDay: parseInt(process.env.DOWNLOAD_RATE_PER_DAY ?? '20', 10),
  },
  rateLimit: {
    apiMaxPerMin: parseInt(process.env.RATE_LIMIT_API_MAX ?? '120', 10),
    authMaxPerMin: parseInt(process.env.RATE_LIMIT_AUTH_MAX ?? '10', 10),
    /** Dedicated bucket for /api/me/releases mutations (batch studio edits). */
    releaseMutationMaxPerMin: parseInt(process.env.RATE_LIMIT_RELEASE_MUTATION_MAX ?? '180', 10),
    /** When true (default), allow requests if Redis is unreachable. */
    redisFailOpen: process.env.RATE_LIMIT_REDIS_FAIL_OPEN !== 'false',
  },
  swagger: {
    docsUser: readSecret('DOCS_USER', 'DOCS_USER_FILE', 'tahti'),
    docsPass,
  },
  mixcloud: {
    clientId: process.env.MIXCLOUD_CLIENT_ID ?? '',
    clientSecret: readSecret('MIXCLOUD_CLIENT_SECRET', 'MIXCLOUD_CLIENT_SECRET_FILE', ''),
    redirectUri:
      process.env.MIXCLOUD_OAUTH_REDIRECT_URI ??
      `${process.env.API_URL ?? 'http://localhost:3001'}/api/me/mixcloud/oauth/callback`,
    oauthStateCookie: 'tahti_mixcloud_oauth',
  },
  /** Sprint 9: Bandcamp import OAuth (optional — set BANDCAMP_CLIENT_ID). */
  bandcamp: {
    clientId: process.env.BANDCAMP_CLIENT_ID ?? '',
    clientSecret: readSecret('BANDCAMP_CLIENT_SECRET', 'BANDCAMP_CLIENT_SECRET_FILE', ''),
    redirectUri:
      process.env.BANDCAMP_OAUTH_REDIRECT_URI ??
      `${process.env.API_URL ?? 'http://localhost:3001'}/api/me/bandcamp/oauth/callback`,
    oauthStateCookie: 'tahti_bandcamp_oauth',
  },
  /** Sprint 9: SoundCloud import OAuth (optional — set SOUNDCLOUD_CLIENT_ID). */
  soundcloud: {
    clientId: process.env.SOUNDCLOUD_CLIENT_ID ?? '',
    clientSecret: readSecret('SOUNDCLOUD_CLIENT_SECRET', 'SOUNDCLOUD_CLIENT_SECRET_FILE', ''),
    redirectUri:
      process.env.SOUNDCLOUD_OAUTH_REDIRECT_URI ??
      `${process.env.API_URL ?? 'http://localhost:3001'}/api/me/soundcloud/oauth/callback`,
    oauthStateCookie: 'tahti_soundcloud_oauth',
  },
  /** MusicBrainz release/recording submission OAuth (optional — set MUSICBRAINZ_CLIENT_ID). */
  musicbrainz: {
    clientId: process.env.MUSICBRAINZ_CLIENT_ID ?? '',
    clientSecret: readSecret('MUSICBRAINZ_CLIENT_SECRET', 'MUSICBRAINZ_CLIENT_SECRET_FILE', ''),
    redirectUri:
      process.env.MUSICBRAINZ_OAUTH_REDIRECT_URI ??
      `${process.env.API_URL ?? 'http://localhost:3001'}/api/me/musicbrainz/oauth/callback`,
    oauthStateCookie: 'tahti_musicbrainz_oauth',
  },
  /** PLAT-080: Google Drive cloud import (optional — set GOOGLE_DRIVE_CLIENT_ID). */
  googleDrive: {
    clientId: process.env.GOOGLE_DRIVE_CLIENT_ID ?? '',
    clientSecret: readSecret('GOOGLE_DRIVE_CLIENT_SECRET', 'GOOGLE_DRIVE_CLIENT_SECRET_FILE', ''),
    developerKey: process.env.GOOGLE_DRIVE_DEVELOPER_KEY ?? '',
    redirectUri:
      process.env.GOOGLE_DRIVE_OAUTH_REDIRECT_URI ??
      `${process.env.API_URL ?? 'http://localhost:3001'}/api/me/google-drive/oauth/callback`,
    oauthStateCookie: 'tahti_google_drive_oauth',
  },
  /**
   * Spotify search + embed (app token) and Listen-widget user OAuth (optional —
   * set SPOTIFY_CLIENT_ID). User OAuth needs the redirect URI allow-listed in the
   * Spotify Developer Dashboard.
   */
  spotify: {
    clientId: process.env.SPOTIFY_CLIENT_ID ?? '',
    clientSecret: readSecret('SPOTIFY_CLIENT_SECRET', 'SPOTIFY_CLIENT_SECRET_FILE', ''),
    redirectUri:
      process.env.SPOTIFY_OAUTH_REDIRECT_URI ??
      `${process.env.API_URL ?? 'http://localhost:3001'}/api/me/spotify/oauth/callback`,
    oauthStateCookie: 'tahti_spotify_oauth',
  },
  /** Tahti Radio Discord bot — env fallback when no DiscordBotSettings row exists. */
  discordBot: {
    clientId: process.env.DISCORD_CLIENT_ID ?? '',
    token: readSecret('DISCORD_TOKEN', 'DISCORD_TOKEN_FILE', ''),
  },
  /** M14: Twitter / X OAuth 2.0 PKCE (optional — set TWITTER_CLIENT_ID). */
  twitter: {
    clientId: process.env.TWITTER_CLIENT_ID ?? '',
    clientSecret: readSecret('TWITTER_CLIENT_SECRET', 'TWITTER_CLIENT_SECRET_FILE', ''),
    redirectUri:
      process.env.TWITTER_OAUTH_REDIRECT_URI ??
      `${process.env.API_URL ?? 'http://localhost:3001'}/api/me/social/twitter/oauth/callback`,
  },
  /** M14: Instagram (Meta Graph API via Facebook Login for Business — optional, set INSTAGRAM_CLIENT_ID). */
  instagram: {
    clientId: process.env.INSTAGRAM_CLIENT_ID ?? '',
    clientSecret: readSecret('INSTAGRAM_CLIENT_SECRET', 'INSTAGRAM_CLIENT_SECRET_FILE', ''),
    redirectUri:
      process.env.INSTAGRAM_OAUTH_REDIRECT_URI ??
      `${process.env.API_URL ?? 'http://localhost:3001'}/api/me/social/instagram/oauth/callback`,
  },
  /** Google sign-in (OpenID Connect). Offered only when both id and secret are set. */
  googleOAuth: {
    clientId: process.env.GOOGLE_OAUTH_CLIENT_ID?.trim() ?? '',
    clientSecret: readSecret('GOOGLE_OAUTH_CLIENT_SECRET', 'GOOGLE_OAUTH_CLIENT_SECRET_FILE', ''),
    redirectUri:
      process.env.GOOGLE_OAUTH_REDIRECT_URI ||
      `${process.env.API_URL ?? 'http://localhost:3001'}/api/auth/oauth/google/callback`,
  },
  /** Facebook Login. Offered only when both id and secret are set. */
  facebookOAuth: {
    clientId: process.env.FACEBOOK_OAUTH_CLIENT_ID?.trim() ?? '',
    clientSecret: readSecret(
      'FACEBOOK_OAUTH_CLIENT_SECRET',
      'FACEBOOK_OAUTH_CLIENT_SECRET_FILE',
      '',
    ),
    redirectUri:
      process.env.FACEBOOK_OAUTH_REDIRECT_URI ||
      `${process.env.API_URL ?? 'http://localhost:3001'}/api/auth/oauth/facebook/callback`,
  },
  /** STREAM-008: optional AcoustID key for live + sound tracklist title lookup. */
  acoustidApiKey: process.env.ACOUSTID_API_KEY?.trim() ?? '',
  /** Last.fm scrobble — optional platform fallback; users usually bring their own API key. */
  lastfm: {
    apiKey: process.env.LASTFM_API_KEY?.trim() ?? '',
    apiSecret: readSecret('LASTFM_API_SECRET', 'LASTFM_API_SECRET_FILE', ''),
    redirectUri:
      process.env.LASTFM_OAUTH_REDIRECT_URI ??
      `${process.env.API_URL ?? 'http://localhost:3001'}/api/me/integrations/lastfm/oauth/callback`,
    oauthTokenCookie: 'tahti_lastfm_oauth_token',
    pendingApiKeyCookie: 'tahti_lastfm_pending_api_key',
    pendingApiSecretCookie: 'tahti_lastfm_pending_api_secret',
  },
  acrcloud: {
    /** Post-production: set ACRCLOUD_ENABLED=true plus keys/secrets to enable identify at ingest. */
    enabled: process.env.ACRCLOUD_ENABLED === 'true',
    host: process.env.ACRCLOUD_HOST ?? 'identify-eu-west-1.acrcloud.com',
    accessKey: readSecret('ACRCLOUD_ACCESS_KEY', 'ACRCLOUD_ACCESS_KEY_FILE', ''),
    accessSecret: readSecret('ACRCLOUD_ACCESS_SECRET', 'ACRCLOUD_ACCESS_SECRET_FILE', ''),
  },
}
