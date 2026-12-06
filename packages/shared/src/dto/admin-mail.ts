// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'

/** Public contact addresses that alias into the shared support mailbox. */
export const SUPPORT_MAIL_ALIASES = [
  'hello@tahti.live',
  'support@tahti.live',
  'hi@tahti.live',
  'help@tahti.live',
  'info@tahti.live',
  'press@tahti.live',
  'tech@tahti.live',
  'legal@tahti.live',
  'tietosuoja@tahti.live',
  'hallitus@tahti.live',
  'ops@tahti.live',
  'admin@tahti.live',
  'board@tahti.live',
] as const

export const AdminMailStatusSchema = z.object({
  configured: z.boolean(),
  replyFrom: z.string().email(),
  aliases: z.array(z.string().email()),
  unseen: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
})

export const AdminMailMessageListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(40),
  offset: z.coerce.number().int().min(0).default(0),
})

export const AdminMailMessageRowSchema = z.object({
  uid: z.number().int().positive(),
  subject: z.string(),
  from: z.string(),
  to: z.string(),
  date: z.string(),
  seen: z.boolean(),
  snippet: z.string(),
})

export const AdminMailMessageListSchema = z.object({
  configured: z.boolean(),
  messages: z.array(AdminMailMessageRowSchema),
  total: z.number().int().nonnegative(),
})

export const AdminMailMessageDetailSchema = z.object({
  uid: z.number().int().positive(),
  subject: z.string(),
  from: z.string(),
  to: z.string(),
  date: z.string(),
  seen: z.boolean(),
  text: z.string(),
  html: z.string().nullable(),
  messageId: z.string().nullable(),
})

export const AdminMailReplyBodySchema = z.object({
  body: z.string().trim().min(1).max(20_000),
  subject: z.string().trim().min(1).max(200).optional(),
})

export const AdminMailUidParamSchema = z.object({
  uid: z.coerce.number().int().positive(),
})

export type AdminMailStatus = z.infer<typeof AdminMailStatusSchema>
export type AdminMailMessageRow = z.infer<typeof AdminMailMessageRowSchema>
export type AdminMailMessageDetail = z.infer<typeof AdminMailMessageDetailSchema>
