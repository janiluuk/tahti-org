// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'

export const ChatTokenResponseSchema = z.object({
  token: z.string(),
  handle: z.string(),
  fingerprint: z.string(),
  supporter: z.boolean(),
  countryCode: z.string().nullable(),
  channelRole: z.enum(['owner', 'moderator']).nullable(),
})

export const ChatTokenOnlyResponseSchema = z.object({
  token: z.string(),
})

export const ChatOkResponseSchema = z.object({
  ok: z.literal(true),
})

export const ChatPresenceResponseSchema = z.object({
  numClients: z.number().int().nonnegative(),
})

export const ChatMemberSchema = z.object({
  handle: z.string(),
  supporter: z.boolean(),
  countryCode: z.string().nullable(),
  channelRole: z.enum(['owner', 'moderator']).nullable(),
})

export type ChatMember = z.infer<typeof ChatMemberSchema>

export const ChatMembersResponseSchema = z.object({
  /** Chat handles connected to the channel right now, owner and moderators first. */
  members: z.array(ChatMemberSchema),
  /** Distinct chat handles connected right now, before the list is capped. */
  count: z.number().int().nonnegative(),
})

export const ChatDailyListenersResponseSchema = z.object({
  /** Null when the artist has turned the count off in their settings. */
  count: z.number().int().nonnegative().nullable(),
  enabled: z.boolean(),
})

export const ChatHistoryMessageSchema = z.object({
  /** Stored message id, so an open chat can drop the line when it is removed. */
  id: z.string().optional(),
  handle: z.string(),
  text: z.string(),
  ts: z.number(),
  supporter: z.boolean().optional(),
  channelRole: z.enum(['owner', 'moderator']).nullable().optional(),
  countryCode: z.string().nullable().optional(),
  system: z.boolean().optional(),
  href: z.string().optional(),
})

export const ChatHistoryResponseSchema = z.object({
  messages: z.array(ChatHistoryMessageSchema),
})

export const ChatAnnouncementViewSchema = z.object({
  id: z.string(),
  body: z.string(),
  createdAt: z.coerce.date(),
})

export const ChatAnnouncementListSchema = z.array(ChatAnnouncementViewSchema)

export const ChannelModeratorViewSchema = z.object({
  userId: z.string(),
  username: z.string(),
  displayName: z.string(),
  grantedAt: z.coerce.date(),
  isOwner: z.boolean(),
})

export const ChannelModeratorListSchema = z.array(ChannelModeratorViewSchema)

export const ModeratedChannelViewSchema = z.object({
  slug: z.string(),
  displayName: z.string(),
  isOwner: z.boolean(),
})

export const ModeratedChannelListSchema = z.array(ModeratedChannelViewSchema)

export const ChatBanViewSchema = z.object({
  id: z.string(),
  fingerprintHash: z.string(),
  handle: z.string().nullable(),
  bannedAt: z.coerce.date(),
})

export const ChatBanListSchema = z.array(ChatBanViewSchema)

export const ChatAccessResponseSchema = z.object({
  chatEnabled: z.boolean(),
  artistUsername: z.string(),
  fanChatEnabled: z.boolean(),
  isSupporter: z.boolean(),
  canJoinFanChat: z.boolean(),
  subscribersOnly: z.boolean(),
  canPostInChat: z.boolean(),
})

export const ChatFanTokenResponseSchema = z.object({
  token: z.string(),
  handle: z.string(),
  channel: z.string(),
  supporter: z.literal(true),
})

export const ChatPublishAckSchema = z.object({
  result: z.object({}).passthrough(),
})

/** Centrifugo proxy error object; `message` is the code string the chat client maps. */
export const ChatPublishRejectSchema = z.object({
  error: z.object({
    code: z.number().int().min(400).max(1999),
    message: z.string(),
  }),
})

export const ChatPublishProxyReplySchema = z.union([ChatPublishAckSchema, ChatPublishRejectSchema])
