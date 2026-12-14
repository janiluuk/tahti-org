// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyInstance, RouteOptions } from 'fastify'

const SECTION_TAGS: Record<string, string> = {
  addons: 'addons',
  announcements: 'channel',
  'api-tokens': 'settings',
  broadcasts: 'channel',
  c: 'channel',
  channel: 'channel',
  channels: 'channel',
  chat: 'chat',
  collections: 'collections',
  comments: 'comments',
  editor: 'studio',
  'fan-subscribers': 'fansubs',
  'fan-tiers': 'fansubs',
  governance: 'governance',
  groups: 'groups',
  'internet-radio': 'internet-radio',
  moderate: 'chat',
  newsletter: 'newsletter',
  notifications: 'settings',
  og: 'discover',
  'press-kit': 'channel',
  'purchase-tiers': 'fansubs',
  purchases: 'fansubs',
  'radio-slot-bookings': 'radio',
  releases: 'releases',
  'rtmp-targets': 'channel',
  sitemap: 'discover',
  smartlink: 'releases',
  'song-requests': 'radio',
  sound: 'tracks',
  'store-settings': 'fansubs',
  'top-lists': 'discover',
  'top-lists-opt-out': 'settings',
  u: 'channel',
  users: 'settings',
  venues: 'venues',
  webhooks: 'webhooks',
}

/** The OpenAPI tag for a route that names none, from its path:
 * `/api/admin/…` → admin, `/internal/…` → internal, otherwise the section
 * after `/api/`, `/api/v1/` or `/api/me/`. */
export function defaultOpenApiTag(url: string): string | null {
  const segments = url.split('?')[0]!.split('/').filter(Boolean)
  if (segments[0] === 'internal') return 'internal'
  if (segments[0] !== 'api') return null
  if (segments[1] === 'admin') return 'admin'
  const section = segments[1] === 'v1' || segments[1] === 'me' ? segments[2] : segments[1]
  if (!section || section.startsWith(':')) return null
  return SECTION_TAGS[section] ?? section
}

/** Gives every documented route without tags one from its path, so the
 * published reference groups it with its neighbours. Docs only: a schema
 * holding just `tags` adds no validation. */
export function addDefaultOpenApiTags(fastify: FastifyInstance): void {
  fastify.addHook('onRoute', (route: RouteOptions) => {
    const schema = (route.schema ?? {}) as { tags?: string[]; hide?: boolean }
    if (schema.hide || (schema.tags && schema.tags.length > 0)) return
    const tag = defaultOpenApiTag(route.url)
    if (!tag) return
    route.schema = { ...schema, tags: [tag] }
  })
}
