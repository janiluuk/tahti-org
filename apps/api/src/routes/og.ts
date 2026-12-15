// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

// Minimal, cacheable HTML documents carrying just <title>/<meta> tags, for
// non-JS-executing link-preview bots (Facebook, Twitter/X, Slack, Discord,
// iMessage) that would otherwise see the SPA's single static index.html for
// every /c, /u, /r, /t, /v route. Real browsers and JS-executing crawlers never hit
// these directly — the web edge only proxies known bot user agents here.
// See tahti-player's packages/tahti-web/SEO-OG-NOTES.md for the plan
// this implements.

import type { FastifyPluginAsync } from 'fastify'
import {
  IdParamSchema,
  SlugParamSchema,
  SmartLinkSlugParamSchema,
  UsernameParamSchema,
  parseRouteParams,
  openApiMediaResponse,
  openApiRedirectResponse,
} from '@tahti/shared'
import { config } from '../config.js'
import { resolveArtistUrl } from '../lib/artist-url.js'
import { resolveChannelUrl } from '../lib/channel-url.js'
import { collectionCoverKey } from '../lib/collection-cover.js'
import {
  type OgImage,
  type OgImageSource,
  ogImageForPage,
  ogImageRedirectTarget,
  pickOgImageSource,
  publicOgImage,
  stableOgImageUrl,
} from '../lib/og-image.js'
import { ogProfileContent, shortDescription } from '../lib/og-profile.js'
import { trackArtistName, userName } from '../lib/safe-names.js'

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function ogPage(opts: {
  title: string
  description: string
  image: OgImage | null
  url: string
  noindex?: boolean
  jsonLd?: Record<string, unknown> | null
  /** Already-escaped body HTML; defaults to the title and description. */
  bodyHtml?: string
}): string {
  const { title, description, image, url } = opts
  const imageTag = image
    ? `\n    <meta property="og:image" content="${escapeHtml(image.url)}" />` +
      (image.type
        ? `\n    <meta property="og:image:type" content="${escapeHtml(image.type)}" />`
        : '')
    : ''
  const twitterImage = image
    ? `\n    <meta name="twitter:image" content="${escapeHtml(image.url)}" />`
    : ''
  const robotsTag = opts.noindex ? '\n    <meta name="robots" content="noindex" />' : ''
  const jsonLdTag = opts.jsonLd
    ? `\n    <script type="application/ld+json">${JSON.stringify(opts.jsonLd).replace(/</g, '\\u003c')}</script>`
    : ''
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(title)}</title>
    <meta name="description" content="${escapeHtml(description)}" />${robotsTag}
    <link rel="canonical" href="${escapeHtml(url)}" />
    <meta property="og:type" content="website" />
    <meta property="og:title" content="${escapeHtml(title)}" />
    <meta property="og:description" content="${escapeHtml(description)}" />
    <meta property="og:url" content="${escapeHtml(url)}" />${imageTag}
    <meta name="twitter:card" content="${image ? 'summary_large_image' : 'summary'}" />
    <meta name="twitter:title" content="${escapeHtml(title)}" />
    <meta name="twitter:description" content="${escapeHtml(description)}" />${twitterImage}${jsonLdTag}
  </head>
  <body>
    ${opts.bodyHtml ?? `<h1>${escapeHtml(title)}</h1>\n    <p>${escapeHtml(description)}</p>`}
  </body>
</html>
`
}

function notFoundPage(
  reply: { status: (n: number) => { type: (t: string) => { send: (b: string) => unknown } } },
  url: string,
) {
  return reply
    .status(404)
    .type('text/html')
    .send(
      ogPage({
        title: 'Not found · Tahti',
        description: 'This page could not be found.',
        image: null,
        url,
      }),
    )
}

const CACHE_CONTROL = 'public, max-age=300'

// Shorter than the presign lifetime in og-image.ts, so a cached redirect
// never points at an expired URL.
const IMAGE_REDIRECT_CACHE_CONTROL = 'public, max-age=300'

const IMAGE_OWNER_SELECT = { avatarUrl: true, avatarPosterUrl: true, backdropUrl: true } as const

type ImageOwner = {
  avatarUrl: string | null
  avatarPosterUrl: string | null
  backdropUrl: string | null
}

// Avatars are mostly WebP and presets are WebP-only, so the static GIF
// poster and the wide profile banner are the raster fallbacks before the
// site image.
function ownerImageCandidates(owner: ImageOwner): Array<string | null> {
  return [owner.avatarUrl, owner.avatarPosterUrl, owner.backdropUrl]
}

function profileImage(owner: ImageOwner): OgImage {
  return publicOgImage(ownerImageCandidates(owner))
}

const ogRoutes: FastifyPluginAsync = async (fastify) => {
  function findCollection(slug: string) {
    return fastify.prisma.collection.findUnique({
      where: { slug },
      select: {
        name: true,
        description: true,
        isPublic: true,
        visibility: true,
        coverUrl: true,
        coverKey: true,
        user: { select: { username: true, displayName: true, ...IMAGE_OWNER_SELECT } },
      },
    })
  }

  function isPreviewable(collection: { isPublic: boolean; visibility: string }): boolean {
    return collection.isPublic || collection.visibility === 'UNLISTED'
  }

  function collectionImageSource(collection: {
    coverUrl: string | null
    coverKey: string | null
    user: ImageOwner
  }): OgImageSource | null {
    const key = collectionCoverKey(collection)
    return pickOgImageSource([
      key ? { key } : collection.coverUrl,
      ...ownerImageCandidates(collection.user),
    ])
  }

  function findPublishedRelease(smartLinkSlug: string) {
    return fastify.prisma.release.findFirst({
      where: { smartLinkSlug, state: 'PUBLISHED' },
      select: {
        title: true,
        description: true,
        artworkUrl: true,
        artworkKey: true,
        user: { select: { username: true, displayName: true, ...IMAGE_OWNER_SELECT } },
      },
    })
  }

  // Releases have no raster rendition of an SVG cover, so an SVG falls
  // through to the artist avatar and then the site image.
  function releaseImageSource(release: {
    artworkUrl: string | null
    artworkKey: string | null
    user: ImageOwner
  }): OgImageSource | null {
    return pickOgImageSource([
      release.artworkKey ? { key: release.artworkKey } : release.artworkUrl,
      ...ownerImageCandidates(release.user),
    ])
  }

  fastify.get(
    '/api/og/image/release/:smartLinkSlug',
    { schema: { response: openApiRedirectResponse(302) } },
    async (request, reply) => {
      const routeParams = parseRouteParams(SmartLinkSlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const release = await findPublishedRelease(routeParams.smartLinkSlug)
      const target = await ogImageRedirectTarget(release ? releaseImageSource(release) : null)
      reply.header('Cache-Control', IMAGE_REDIRECT_CACHE_CONTROL)
      return reply.redirect(target, 302)
    },
  )

  fastify.get(
    '/api/og/image/collection/:slug',
    { schema: { response: openApiRedirectResponse(302) } },
    async (request, reply) => {
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const collection = await findCollection(routeParams.slug)
      const target = await ogImageRedirectTarget(
        collection && isPreviewable(collection) ? collectionImageSource(collection) : null,
      )
      reply.header('Cache-Control', IMAGE_REDIRECT_CACHE_CONTROL)
      return reply.redirect(target, 302)
    },
  )

  fastify.get(
    '/api/og/channel/:slug',
    { schema: { response: openApiMediaResponse('text/html') } },
    async (request, reply) => {
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { slug } = routeParams
      const url = resolveChannelUrl(slug)

      const channel = await fastify.prisma.channel.findUnique({
        where: { slug },
        select: {
          user: { select: { username: true, displayName: true, bio: true, ...IMAGE_OWNER_SELECT } },
        },
      })
      if (!channel) return notFoundPage(reply, url)

      const name = userName(channel.user)
      const image = profileImage(channel.user)
      const description =
        channel.user.bio || `Listen to ${name}'s live channel, sound, and programme on Tahti.`
      reply.header('Cache-Control', CACHE_CONTROL)
      return reply.type('text/html').send(
        ogPage({
          title: `${name} live on Tahti`,
          description,
          image,
          url,
          jsonLd: {
            '@context': 'https://schema.org',
            '@type': 'MusicGroup',
            name,
            url,
            description,
            image: image.url,
          },
        }),
      )
    },
  )

  fastify.get(
    '/api/og/profile/:username',
    { schema: { response: openApiMediaResponse('text/html') } },
    async (request, reply) => {
      const routeParams = parseRouteParams(UsernameParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { username } = routeParams
      const url = resolveArtistUrl(username)

      const now = new Date()
      const user = await fastify.prisma.user.findUnique({
        where: { username },
        select: {
          username: true,
          displayName: true,
          bio: true,
          fullBio: true,
          socialLinks: true,
          defaultLocation: true,
          deletedAt: true,
          suspendedAt: true,
          ...IMAGE_OWNER_SELECT,
          channel: {
            select: {
              sounds: {
                where: { isPublic: true, status: 'READY' },
                orderBy: { createdAt: 'desc' },
                take: 20,
                select: { id: true, title: true, genre: true },
              },
            },
          },
          releases: {
            where: { state: 'PUBLISHED' },
            orderBy: { releaseDate: 'desc' },
            take: 20,
            select: { title: true, smartLinkSlug: true, releaseDate: true, genre: true },
          },
          events: {
            where: { visibility: 'PUBLIC', status: 'PUBLISHED', startAt: { gte: now } },
            orderBy: { startAt: 'asc' },
            take: 10,
            select: { title: true, startAt: true, venue: { select: { name: true, city: true } } },
          },
        },
      })
      if (!user || user.deletedAt || user.suspendedAt) return notFoundPage(reply, url)
      const name = userName(user)
      const image = profileImage(user)
      const bio = user.bio?.trim() || user.fullBio?.trim() || ''
      const description = bio
        ? shortDescription(bio)
        : `Explore ${name}'s music, releases, collections, and live channel on Tahti.`
      const { bodyHtml, jsonLd } = ogProfileContent({
        name,
        url,
        appUrl: config.appUrl,
        image: image.url,
        bio: user.bio,
        fullBio: user.fullBio,
        location: user.defaultLocation?.trim() || null,
        socialLinks: user.socialLinks,
        tracks: user.channel?.sounds ?? [],
        releases: user.releases,
        events: user.events,
      })

      reply.header('Cache-Control', CACHE_CONTROL)
      return reply.type('text/html').send(
        ogPage({
          title: `${name} on Tahti`,
          description,
          image,
          url,
          jsonLd,
          bodyHtml,
        }),
      )
    },
  )

  fastify.get(
    '/api/og/release/:smartLinkSlug',
    { schema: { response: openApiMediaResponse('text/html') } },
    async (request, reply) => {
      const routeParams = parseRouteParams(SmartLinkSlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { smartLinkSlug } = routeParams
      const url = `${config.appUrl.replace(/\/$/, '')}/r/${smartLinkSlug}`

      const release = await findPublishedRelease(smartLinkSlug)
      if (!release) return notFoundPage(reply, url)

      const image = ogImageForPage(
        releaseImageSource(release),
        stableOgImageUrl('release', smartLinkSlug),
      )
      reply.header('Cache-Control', CACHE_CONTROL)
      return reply.type('text/html').send(
        ogPage({
          title: `${release.title} by ${userName(release.user)} on Tahti`,
          description:
            release.description ||
            `Listen to ${release.title} and find its official links on Tahti.`,
          image,
          url,
        }),
      )
    },
  )

  // Public, finished tracks only: a private track's share link (?key=) must
  // not hand its title to whichever bot unfurls it.
  fastify.get(
    '/api/og/track/:id',
    { schema: { response: openApiMediaResponse('text/html') } },
    async (request, reply) => {
      const routeParams = parseRouteParams(IdParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { id } = routeParams
      const url = `${config.appUrl.replace(/\/$/, '')}/t/${encodeURIComponent(id)}`

      const track = await fastify.prisma.sound.findFirst({
        where: {
          id,
          isPublic: true,
          status: 'READY',
          channel: { user: { deletedAt: null, suspendedAt: null } },
        },
        select: {
          title: true,
          artistName: true,
          description: true,
          bannerUrl: true,
          channel: {
            select: {
              user: { select: { username: true, displayName: true, ...IMAGE_OWNER_SELECT } },
            },
          },
        },
      })
      if (!track) return notFoundPage(reply, url)

      const artist = trackArtistName(track)
      const image = publicOgImage([track.bannerUrl, ...ownerImageCandidates(track.channel.user)])
      const description = track.description || `Listen to ${track.title} by ${artist} on Tahti.`
      const artistUrl = resolveArtistUrl(track.channel.user.username)
      reply.header('Cache-Control', CACHE_CONTROL)
      return reply.type('text/html').send(
        ogPage({
          title: `${track.title} by ${artist} on Tahti`,
          description,
          image,
          url,
          jsonLd: {
            '@context': 'https://schema.org',
            '@type': 'MusicRecording',
            name: track.title,
            url,
            description,
            image: image.url,
            byArtist: {
              '@type': 'MusicGroup',
              name: artist,
              url: artistUrl,
            },
          },
        }),
      )
    },
  )

  // Verified venues only, matching GET /api/v1/venues/:slug.
  fastify.get(
    '/api/og/venue/:slug',
    { schema: { response: openApiMediaResponse('text/html') } },
    async (request, reply) => {
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { slug } = routeParams
      const url = `${config.appUrl.replace(/\/$/, '')}/v/${encodeURIComponent(slug)}`

      const venue = await fastify.prisma.venue.findFirst({
        where: { slug, verifiedAt: { not: null } },
        select: { name: true, city: true, description: true, photos: true },
      })
      if (!venue) return notFoundPage(reply, url)

      reply.header('Cache-Control', CACHE_CONTROL)
      return reply.type('text/html').send(
        ogPage({
          title: `${venue.name}, ${venue.city} on Tahti`,
          description:
            venue.description || `Live sets and upcoming broadcasts from ${venue.name} on Tahti.`,
          image: publicOgImage(venue.photos),
          url,
        }),
      )
    },
  )

  // Slug is globally unique (Collection.slug @unique) — no username needed
  // to look it up, even though the canonical URL nests it under one
  // (/u/:username/c/:slug) for readability. Matches the SPA's own
  // fetchCollection(slug) call.
  fastify.get(
    '/api/og/collection/:slug',
    { schema: { response: openApiMediaResponse('text/html') } },
    async (request, reply) => {
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { slug } = routeParams

      const collection = await findCollection(slug)
      const fallbackUrl = `${config.appUrl.replace(/\/$/, '')}/u/${collection?.user.username ?? ''}/c/${slug}`
      if (!collection || !isPreviewable(collection)) return notFoundPage(reply, fallbackUrl)

      const url = `${config.appUrl.replace(/\/$/, '')}/u/${collection.user.username}/c/${slug}`
      const image = ogImageForPage(
        collectionImageSource(collection),
        stableOgImageUrl('collection', slug),
      )
      const owner = userName(collection.user)
      reply.header('Cache-Control', CACHE_CONTROL)
      return reply.type('text/html').send(
        ogPage({
          title: `${collection.name} by ${owner} on Tahti`,
          description:
            collection.description ||
            `Listen to ${collection.name}, a collection by ${owner} on Tahti.`,
          image,
          url,
          noindex: !collection.isPublic,
        }),
      )
    },
  )
}

export default ogRoutes
