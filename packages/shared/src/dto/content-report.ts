// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'

export const ContentReportTargetTypeSchema = z.enum([
  'SOUND_ITEM',
  'RELEASE',
  'CHANNEL',
  'COLLECTION',
  'MOTION_COMMENT',
  'COMMENT',
  'DISCUSSION_POST',
])

export const ContentReportReasonSchema = z.enum([
  'COPYRIGHT',
  'IMPERSONATION',
  'HARASSMENT',
  'SPAM',
  'ILLEGAL_CONTENT',
  'OTHER',
])

export const ContentReportStatusSchema = z.enum(['OPEN', 'REVIEWING', 'ACTIONED', 'DISMISSED'])

export const SubmitContentReportSchema = z.object({
  targetType: ContentReportTargetTypeSchema,
  targetId: z.string().trim().min(1),
  reason: ContentReportReasonSchema,
  details: z.string().trim().max(2000).optional(),
})

export const SubmitContentReportResponseSchema = z.object({
  ok: z.literal(true),
  reportId: z.string(),
})

/** A report the signed-in user filed, with where it stands. The board's
 * internal note is not shown. */
export const MyContentReportSchema = z.object({
  id: z.string(),
  targetType: ContentReportTargetTypeSchema,
  /** Title of the reported thing; null once it's gone. */
  targetLabel: z.string().nullable(),
  targetUrl: z.string().nullable(),
  reason: ContentReportReasonSchema,
  status: ContentReportStatusSchema,
  createdAt: z.coerce.date(),
  resolvedAt: z.coerce.date().nullable(),
})

export const MyContentReportListSchema = z.object({
  reports: z.array(MyContentReportSchema),
})

export const AdminContentReportListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  status: ContentReportStatusSchema.optional(),
  /** Only reports about this kind of thing, e.g. `COMMENT`. */
  targetType: ContentReportTargetTypeSchema.optional(),
})

export const AdminContentReportRowSchema = z.object({
  id: z.string(),
  targetType: ContentReportTargetTypeSchema,
  targetId: z.string(),
  /** Title of the reported thing, or who wrote the reported comment. Null once it's gone. */
  targetLabel: z.string().nullable(),
  /** Web path of the page the reported thing is on. */
  targetUrl: z.string().nullable(),
  /** The reported comment's text. */
  targetExcerpt: z.string().nullable(),
  reason: ContentReportReasonSchema,
  details: z.string().nullable(),
  status: ContentReportStatusSchema,
  resolvedById: z.string().nullable(),
  resolvedByDisplayName: z.string().nullable(),
  resolutionNote: z.string().nullable(),
  resolvedAt: z.coerce.date().nullable(),
  createdAt: z.coerce.date(),
})

export const AdminContentReportListSchema = z.object({
  page: z.number().int(),
  limit: z.number().int(),
  total: z.number().int(),
  reports: z.array(AdminContentReportRowSchema),
})

export const AdminContentReportPatchSchema = z
  .object({
    status: ContentReportStatusSchema.optional(),
    resolutionNote: z.string().trim().max(2000).optional(),
  })
  .refine((o) => Object.keys(o).length > 0, { message: 'No fields to update' })

export const ContentReportIdParamSchema = z.object({
  id: z.coerce.bigint().positive(),
})
