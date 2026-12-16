// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'

/** Largest reference track accepted for mastering. */
export const MASTERING_REFERENCE_MAX_BYTES = 200 * 1024 * 1024

export const SoundMasteringReferenceUploadSchema = z.object({
  filename: z.string().trim().min(1).max(200),
  contentType: z
    .string()
    .trim()
    .regex(/^audio\//, 'The reference must be an audio file'),
  sizeBytes: z.number().int().positive().max(MASTERING_REFERENCE_MAX_BYTES),
})

export const SoundMasteringReferenceUploadResponseSchema = z.object({
  key: z.string(),
  uploadUrl: z.string().url(),
})

export const SoundMasteringRenderSchema = z.object({
  referenceKey: z.string().min(1).max(300),
  /** Shown in the saved version's label, e.g. the reference file's name. */
  referenceName: z.string().trim().max(120).optional(),
})

export const SoundMasteringJobStatusSchema = z.enum(['PENDING', 'PROCESSING', 'READY', 'ERROR'])

/** The track's latest mastering: the original and the mastered preview to
 * compare, and whether the preview has been saved as a version. */
export const SoundMasteringStatusSchema = z.object({
  job: z
    .object({
      id: z.string(),
      status: SoundMasteringJobStatusSchema,
      referenceName: z.string().nullable(),
      errorMessage: z.string().nullable(),
      previewUrl: z.string().url().nullable(),
      peaks: z.array(z.number().int().min(0).max(255)).nullable(),
      versionId: z.string().nullable(),
      expiresAt: z.string().nullable(),
      createdAt: z.string(),
    })
    .nullable(),
})

export const SoundMasteringStartResponseSchema = z.object({
  jobId: z.string(),
  status: SoundMasteringJobStatusSchema,
})

export const SoundMasteringSaveResponseSchema = z.object({
  versionId: z.string(),
  versionNumber: z.number().int(),
})

export type SoundMasteringReferenceUpload = z.infer<typeof SoundMasteringReferenceUploadSchema>
export type SoundMasteringRender = z.infer<typeof SoundMasteringRenderSchema>
export type SoundMasteringStatus = z.infer<typeof SoundMasteringStatusSchema>
