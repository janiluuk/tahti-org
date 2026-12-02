// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'

/** Crop rectangle in pixels of the image it was drawn on. */
export const ImageCropRectSchema = z.object({
  x: z.number().int().min(0),
  y: z.number().int().min(0),
  width: z.number().int().min(1),
  height: z.number().int().min(1),
})

export const ImageOriginalPrepareSchema = z.object({
  contentType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  size: z.number().int().min(1),
})

export const ImageOriginalPrepareResponseSchema = z.object({
  originalKey: z.string(),
  uploadUrl: z.string(),
  expiresAt: z.string().datetime(),
})

/** Links a stored, cropped image to the original it was cut from. `crop` is
 * in pixels of the uploaded original, or of the stored original when
 * `originalKey` is one the caller already saved (a re-crop). */
export const ImageOriginalSaveSchema = z.object({
  imageKey: z.string().min(1).max(512),
  originalKey: z.string().min(1).max(512),
  crop: ImageCropRectSchema,
})

export const ImageOriginalQuerySchema = z.object({
  imageUrl: z.string().min(1).max(4096),
})

export const ImageOriginalViewSchema = z.object({
  originalKey: z.string(),
  /** Presigned; originals are private. */
  originalUrl: z.string(),
  crop: ImageCropRectSchema,
})

export type ImageCropRect = z.infer<typeof ImageCropRectSchema>
export type ImageOriginalView = z.infer<typeof ImageOriginalViewSchema>
