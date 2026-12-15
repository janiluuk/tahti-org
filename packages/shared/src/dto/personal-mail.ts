// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'
import { AdminMailMessageDetailSchema, AdminMailMessageRowSchema } from './admin-mail.js'

/** Why someone cannot activate username@tahti.live yet. */
export const PersonalMailBlockSchema = z.enum(['not-eligible', 'reserved-name', 'unavailable'])

export const PersonalMailStatusSchema = z.object({
  /** The server can create mailboxes at all. */
  available: z.boolean(),
  eligible: z.boolean(),
  blocked: PersonalMailBlockSchema.nullable(),
  address: z.string(),
  active: z.boolean(),
  activatedAt: z.string().nullable(),
  unseen: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
})

export const PersonalMailFolderSchema = z.enum(['inbox', 'sent'])

export const PersonalMailListQuerySchema = z.object({
  folder: PersonalMailFolderSchema.default('inbox'),
  limit: z.coerce.number().int().min(1).max(100).default(40),
  offset: z.coerce.number().int().min(0).default(0),
})

export const PersonalMailMessageQuerySchema = z.object({
  folder: PersonalMailFolderSchema.default('inbox'),
})

export const PersonalMailListSchema = z.object({
  messages: z.array(AdminMailMessageRowSchema),
  total: z.number().int().nonnegative(),
})

export const PersonalMailMessageSchema = AdminMailMessageDetailSchema

export const PersonalMailReplyBodySchema = z.object({
  body: z.string().trim().min(1).max(20_000),
})

export const PersonalMailSendBodySchema = z.object({
  to: z.string().trim().email().max(320),
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(20_000),
})

export const PersonalMailSentSchema = z.object({ ok: z.literal(true) })

export type PersonalMailBlock = z.infer<typeof PersonalMailBlockSchema>
export type PersonalMailStatus = z.infer<typeof PersonalMailStatusSchema>
export type PersonalMailFolder = z.infer<typeof PersonalMailFolderSchema>
