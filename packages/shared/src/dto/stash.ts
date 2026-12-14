// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'

// PERF-008: was a fully unbounded findMany with an eager shares include.
export const StashListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(100),
})

export const StashSharePermissionSchema = z.enum(['READ', 'DOWNLOAD'])

export const CreateStashShareSchema = z.object({
  granteeUsername: z.string().trim().min(1).max(64).optional(),
  permission: StashSharePermissionSchema.default('READ'),
  /** 0 or omitted means the link never expires. */
  expiresInDays: z.number().int().min(0).max(365).optional(),
})

export const StashShareViewSchema = z.object({
  id: z.string(),
  granteeUsername: z.string().nullable(),
  token: z.string(),
  permission: z.string(),
  fileCount: z.number().int(),
  expiresAt: z.coerce.date().nullable(),
  createdAt: z.coerce.date(),
})

export const StashFileViewSchema = z.object({
  id: z.string(),
  filename: z.string(),
  contentType: z.string(),
  sizeBytes: z.string(),
  format: z.string().nullable(),
  bitDepth: z.number().int().nullable(),
  sampleRate: z.number().int().nullable(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
  shareCount: z.number().int(),
  shares: z.array(StashShareViewSchema),
})

export const StashPagedListSchema = z.object({
  page: z.number().int(),
  limit: z.number().int(),
  total: z.number().int(),
  files: z.array(StashFileViewSchema),
})

export const StashPrepareResponseSchema = z.object({
  objectKey: z.string(),
  uploadUrl: z.string(),
  expiresAt: z.string(),
})

export const StashCreatedSchema = z.object({
  id: z.string(),
  filename: z.string(),
  createdAt: z.coerce.date(),
})

export const StashDownloadSchema = z.object({
  url: z.string(),
  filename: z.string(),
})

export const StashShareCreatedSchema = z.object({
  id: z.string(),
  token: z.string(),
  permission: z.string(),
  expiresAt: z.coerce.date().nullable(),
})

/** Stash file delete and share revoke answer 200 `{ ok: true }`, not 204. */
export const StashOkSchema = z.object({
  ok: z.literal(true),
})

export const StashPrepareBodySchema = z.object({
  filename: z.string().min(1),
  contentType: z.string().min(1),
  sizeBytes: z.number().int().min(0).optional(),
  format: z.string().optional(),
})

export const StashCreateBodySchema = z.object({
  objectKey: z.string().min(1),
  filename: z.string().min(1),
  contentType: z.string().min(1),
  sizeBytes: z.number().int().min(0),
  format: z.string().nullable().optional(),
  bitDepth: z.number().int().nullable().optional(),
  sampleRate: z.number().int().nullable().optional(),
})
