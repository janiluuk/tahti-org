// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'

export const CommentBodySchema = z.object({
  body: z.string().trim().min(1, 'Comment cannot be empty').max(2000),
  /** Reply under this top-level comment on the same track, channel or event. */
  parentId: z.string().min(1).max(64).optional(),
  /** The commenter asks the artist something; shown first in Studio → Comments. */
  isQuestion: z.boolean().optional(),
})
export type CommentBodyInput = z.infer<typeof CommentBodySchema>

export const CommentItemSchema = z.object({
  id: z.string(),
  body: z.string(),
  authorUsername: z.string(),
  authorDisplayName: z.string(),
  authorAvatarUrl: z.string().nullable(),
  createdAt: z.coerce.date(),
  parentId: z.string().nullable().optional(),
  isQuestion: z.boolean().optional(),
})
export type CommentItem = z.infer<typeof CommentItemSchema>

export const CommentInboxQuerySchema = z.object({
  filter: z.enum(['all', 'questions', 'unanswered']).default('all'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
})

export const CommentInboxItemSchema = z.object({
  id: z.string(),
  body: z.string(),
  createdAt: z.coerce.date(),
  isQuestion: z.boolean(),
  answered: z.boolean(),
  unread: z.boolean(),
  authorUsername: z.string(),
  authorDisplayName: z.string(),
  authorAvatarUrl: z.string().nullable(),
  target: z.object({
    kind: z.enum(['track', 'channel', 'event']),
    id: z.string(),
    title: z.string(),
    url: z.string(),
  }),
  replies: z.array(CommentItemSchema),
})
export type CommentInboxItem = z.infer<typeof CommentInboxItemSchema>

export const CommentInboxSchema = z.object({
  items: z.array(CommentInboxItemSchema),
  unreadCount: z.number().int(),
  unansweredQuestionCount: z.number().int(),
})
export type CommentInboxResponse = z.infer<typeof CommentInboxSchema>

export const CommentsListSchema = z.object({
  comments: z.array(CommentItemSchema),
  commentsEnabled: z.boolean(),
})
export type CommentsListResponse = z.infer<typeof CommentsListSchema>

/** Per-track / per-channel override — always a single required boolean, matching ChatSettingsPatchSchema. */
export const CommentsEnabledPatchSchema = z.object({
  commentsEnabled: z.boolean(),
})
export type CommentsEnabledPatchInput = z.infer<typeof CommentsEnabledPatchSchema>

/** User-level defaults applied to new tracks/channel — both optional, at least one required. */
export const CommentDefaultsPatchSchema = z
  .object({
    defaultTrackCommentsEnabled: z.boolean().optional(),
    defaultChannelCommentsEnabled: z.boolean().optional(),
  })
  .refine((o) => Object.keys(o).length > 0, { message: 'No fields to update' })
export type CommentDefaultsPatchInput = z.infer<typeof CommentDefaultsPatchSchema>

export const CommentDefaultsResponseSchema = z.object({
  defaultTrackCommentsEnabled: z.boolean(),
  defaultChannelCommentsEnabled: z.boolean(),
})
