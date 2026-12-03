// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'
import { ContentReportStatusSchema } from './content-report.js'

export const PatternFraudAppealCodeSchema = z.enum([
  'BATCH_ACCOUNTS',
  'EVEN_INTERVALS',
  'NETWORK_CLUSTERS',
  'RECIPROCAL_RINGS',
])

export const CreatePatternFraudAppealSchema = z.object({
  code: PatternFraudAppealCodeSchema,
  body: z.string().trim().min(1).max(4000),
})

export const PatternFraudAppealRowSchema = z.object({
  id: z.string(),
  code: PatternFraudAppealCodeSchema,
  body: z.string(),
  status: ContentReportStatusSchema,
  channelId: z.string(),
  channelSlug: z.string().optional(),
  resolutionNote: z.string().nullable(),
  resolvedAt: z.coerce.date().nullable(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
})

export const PatternFraudAppealListSchema = z.object({
  appeals: z.array(PatternFraudAppealRowSchema),
})

export const AdminPatternFraudAppealListQuerySchema = z.object({
  status: ContentReportStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
})

export const AdminPatternFraudAppealRowSchema = PatternFraudAppealRowSchema.extend({
  artistId: z.string(),
  artistUsername: z.string(),
  artistDisplayName: z.string(),
})

export const AdminPatternFraudAppealListSchema = z.object({
  appeals: z.array(AdminPatternFraudAppealRowSchema),
})

export const AdminPatternFraudAppealPatchSchema = z
  .object({
    status: ContentReportStatusSchema.optional(),
    resolutionNote: z.string().trim().min(1).max(2000).nullable().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, 'Nothing to change')

export const PatternFraudAppealIdParamSchema = z.object({
  id: z.string().min(1),
})
