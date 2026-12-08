// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'
import { AI_DJ_LANGUAGES, AI_DJ_SEGMENT_KINDS } from '../ai-dj.js'

export const AiDjSegmentKindSchema = z.enum(AI_DJ_SEGMENT_KINDS)
export const AiDjLanguageSchema = z.enum(AI_DJ_LANGUAGES)
export const AiDjSegmentStatusSchema = z.enum(['PENDING_REVIEW', 'APPROVED', 'REJECTED', 'FAILED'])
export const SongRequestStatusSchema = z.enum(['PENDING', 'SCHEDULED', 'PLAYED', 'DECLINED'])

export const AiDjSettingsSchema = z.object({
  enabled: z.boolean(),
  chattiness: z.number().int().min(0).max(2),
  stationSlugs: z.array(z.string()),
  languages: z.array(AiDjLanguageSchema),
  requireReview: z.boolean(),
  requestsOpen: z.boolean(),
  /** Slugs the AI DJ can be switched on for (platform stations only). */
  availableStations: z.array(z.object({ slug: z.string(), name: z.string() })),
  /** False when AI_DJ_LOCALAI_HOSTS is not set on the server. */
  backendConfigured: z.boolean(),
  updatedAt: z.coerce.date().nullable(),
})
export type AiDjSettingsView = z.infer<typeof AiDjSettingsSchema>

export const PatchAiDjSettingsSchema = z
  .object({
    enabled: z.boolean(),
    chattiness: z.number().int().min(0).max(2),
    stationSlugs: z.array(z.string().min(1).max(64)).max(4),
    languages: z.array(AiDjLanguageSchema).min(1).max(2),
    requireReview: z.boolean(),
    requestsOpen: z.boolean(),
  })
  .partial()

export const AiDjSegmentViewSchema = z.object({
  id: z.string(),
  channelSlug: z.string().nullable(),
  kind: AiDjSegmentKindSchema,
  language: AiDjLanguageSchema,
  text: z.string(),
  facts: z.record(z.unknown()),
  status: AiDjSegmentStatusSchema,
  rejectReason: z.string().nullable(),
  targetSoundTitle: z.string().nullable(),
  renderStatus: z.enum(['READY', 'PROCESSING', 'ERROR']).nullable(),
  /** Presigned preview of the voiced clip; null until rendered. */
  audioUrl: z.string().nullable(),
  durationSec: z.number().int().nullable(),
  expiresAt: z.coerce.date(),
  createdAt: z.coerce.date(),
  reviewedAt: z.coerce.date().nullable(),
})
export type AiDjSegmentView = z.infer<typeof AiDjSegmentViewSchema>

export const AiDjSegmentListQuerySchema = z.object({
  status: AiDjSegmentStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
})

export const AiDjSegmentListSchema = z.object({
  segments: z.array(AiDjSegmentViewSchema),
  counts: z.record(AiDjSegmentStatusSchema, z.number().int()),
})

export const ReviewAiDjSegmentSchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
    reason: z.string().trim().max(300).optional(),
  })
  .refine((b) => b.decision === 'approve' || (b.reason ?? '').length > 0, {
    message: 'Say why the segment is rejected',
    path: ['reason'],
  })

export const AiDjPromptTemplateViewSchema = z.object({
  kind: AiDjSegmentKindSchema,
  language: AiDjLanguageSchema,
  body: z.string(),
  tone: z.string(),
  isDefault: z.boolean(),
  updatedAt: z.coerce.date().nullable(),
})

export const AiDjPromptTemplateListSchema = z.object({
  templates: z.array(AiDjPromptTemplateViewSchema),
})

export const AiDjPromptTemplateParamsSchema = z.object({
  kind: AiDjSegmentKindSchema,
  language: AiDjLanguageSchema,
})

export const PutAiDjPromptTemplateSchema = z.object({
  body: z
    .string()
    .trim()
    .min(20)
    .max(2000)
    .refine((b) => b.includes('{facts}'), 'The template must include {facts}'),
  tone: z.string().trim().max(300).optional(),
})

export const AiDjOptOutSchema = z.object({ optOut: z.boolean() })

export const SongRequestCreateSchema = z.object({
  soundId: z.string().min(1),
  message: z.string().trim().max(140).optional(),
})

export const SongRequestViewSchema = z.object({
  id: z.string(),
  soundId: z.string(),
  soundTitle: z.string(),
  artistName: z.string().nullable(),
  requesterName: z.string(),
  message: z.string().nullable(),
  status: SongRequestStatusSchema,
  createdAt: z.coerce.date(),
})

export const SongRequestListSchema = z.object({ requests: z.array(SongRequestViewSchema) })

export const StationLibraryQuerySchema = z.object({
  q: z.string().trim().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
})

export const StationLibraryTrackSchema = z.object({
  id: z.string(),
  title: z.string(),
  artistName: z.string().nullable(),
  durationSec: z.number().int().nullable(),
})

export const StationLibrarySchema = z.object({
  requestsOpen: z.boolean(),
  tracks: z.array(StationLibraryTrackSchema),
})
