// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import {
  ChatMembersResponseSchema,
  SlugParamSchema,
  openApiResponse,
  parseRouteParams,
  type ChatMember,
} from '@tahti/shared'
import { config } from '../../config.js'
import { getCachedJson } from '../../lib/json-cache.js'

export const CHAT_MEMBER_LIST_LIMIT = 200

type PresenceClient = {
  user?: string
  conn_info?: {
    supporter?: boolean
    countryCode?: string | null
    channelRole?: 'owner' | 'moderator' | null
  } | null
}

const ROLE_RANK: Record<string, number> = { owner: 0, moderator: 1 }

/** Turns Centrifugo presence into the public chat member list.
 * A chat connection's `user` is `handle#fingerprint`; the fingerprint never
 * leaves the server. Viewer-only connections (`viewer#…`) never posted in
 * chat, so they are not members. */
export function chatMembersFromPresence(
  presence: Record<string, PresenceClient> | null | undefined,
): { members: ChatMember[]; count: number } {
  const byHandle = new Map<string, ChatMember>()
  for (const client of Object.values(presence ?? {})) {
    const sub = client.user ?? ''
    const cut = sub.lastIndexOf('#')
    if (cut <= 0 || sub.startsWith('viewer#')) continue
    const handle = sub.slice(0, cut).trim().slice(0, 32)
    if (!handle) continue
    const info = client.conn_info ?? {}
    const existing = byHandle.get(handle)
    byHandle.set(handle, {
      handle,
      supporter: Boolean(existing?.supporter || info.supporter),
      countryCode: existing?.countryCode ?? info.countryCode ?? null,
      channelRole: existing?.channelRole ?? info.channelRole ?? null,
    })
  }
  const all = Array.from(byHandle.values()).sort((a, b) => {
    const rank = (m: ChatMember) => ROLE_RANK[m.channelRole ?? ''] ?? (m.supporter ? 2 : 3)
    return rank(a) - rank(b) || a.handle.localeCompare(b.handle)
  })
  return { members: all.slice(0, CHAT_MEMBER_LIST_LIMIT), count: all.length }
}

const chatMembersRoute: FastifyPluginAsync = async (fastify) => {
  // GET /api/channels/:slug/chat-members — who is in the chat right now (Centrifugo presence)
  fastify.get(
    '/api/channels/:slug/chat-members',
    {
      schema: {
        tags: ['chat'],
        response: openApiResponse(ChatMembersResponseSchema, 'ChatMembers'),
      },
    },
    async (request, reply) => {
      const routeParams = parseRouteParams(SlugParamSchema, request.params)
      if (!routeParams) return reply.status(400).send({ error: 'Invalid path parameters' })
      const { slug } = routeParams

      const channel = await fastify.prisma.channel.findUnique({
        where: { slug },
        select: { id: true },
      })
      if (!channel) return reply.status(404).send({ error: 'Channel not found' })

      const result = await getCachedJson(`chat-members:${slug}`, 5, async () => {
        try {
          const res = await fetch(`${config.centrifugo.apiUrl}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `apikey ${config.centrifugo.apiKey}`,
            },
            body: JSON.stringify({
              method: 'presence',
              params: { channel: `channel:${slug}` },
            }),
            signal: AbortSignal.timeout(2000),
          })
          if (!res.ok) return { members: [], count: 0 }
          const data = (await res.json()) as {
            result?: { presence?: Record<string, PresenceClient> }
          }
          return chatMembersFromPresence(data.result?.presence)
        } catch {
          return { members: [], count: 0 }
        }
      })
      return reply.send(result)
    },
  )
}

export default chatMembersRoute
