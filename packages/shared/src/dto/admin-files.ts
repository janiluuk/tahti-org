// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'
import { SOUND_CONTENT_TYPES } from './sound-metadata.js'

/** Board-wide sound browser — one compact row per track across all users. */
export const AdminFileRowSchema = z.object({
  id: z.string(),
  title: z.string(),
  artistName: z.string(),
  genre: z.string().nullable(),
  genreCustom: z.string().nullable(),
  contentType: z.enum(SOUND_CONTENT_TYPES),
  status: z.string(),
  isPublic: z.boolean(),
  durationSec: z.number().int().nullable(),
  sizeBytes: z.number().nullable(),
  format: z.string().nullable(),
  bannerUrl: z.string().nullable(),
  createdAt: z.string().datetime(),
  channelSlug: z.string(),
  userId: z.string(),
  username: z.string(),
  displayName: z.string(),
  /** Count of SoundVersion rows (re-renders/edits kept as history). */
  revisionCount: z.number().int(),
})

export type AdminFileRow = z.infer<typeof AdminFileRowSchema>

export const AdminFilesListResponseSchema = z.object({
  items: z.array(AdminFileRowSchema),
  nextCursor: z.string().nullable(),
  total: z.number().int(),
})

export type AdminFilesListResponse = z.infer<typeof AdminFilesListResponseSchema>

export const AdminFilesFacetsResponseSchema = z.object({
  users: z.array(
    z.object({
      id: z.string(),
      username: z.string(),
      displayName: z.string(),
    }),
  ),
  genres: z.array(z.string()),
  contentTypes: z.array(z.enum(SOUND_CONTENT_TYPES)),
})

export type AdminFilesFacetsResponse = z.infer<typeof AdminFilesFacetsResponseSchema>

export const AdminFilesBulkPatchSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(200),
  genre: z.string().max(80).nullable().optional(),
  genreCustom: z.string().max(80).nullable().optional(),
  contentType: z.enum(SOUND_CONTENT_TYPES).optional(),
  isPublic: z.boolean().optional(),
  license: z
    .enum([
      'ALL_RIGHTS_RESERVED',
      'CC_BY',
      'CC_BY_NC',
      'CC_BY_NC_SA',
      'CC_BY_NC_ND',
      'CC_BY_SA',
      'CC0',
    ])
    .optional(),
})

export type AdminFilesBulkPatch = z.infer<typeof AdminFilesBulkPatchSchema>

export const AdminFilesBulkPatchResponseSchema = z.object({
  updated: z.number().int(),
})

export const AdminFilesBulkDeleteSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(200),
})
export type AdminFilesBulkDelete = z.infer<typeof AdminFilesBulkDeleteSchema>

export const AdminFilesBulkDeleteResponseSchema = z.object({
  deleted: z.number().int(),
  /** Ids that were not deleted, each with the reason shown to the board. */
  failed: z.array(z.object({ id: z.string(), error: z.string() })),
})

export const AdminFileAudioResponseSchema = z.object({
  audioUrl: z.string().nullable(),
  title: z.string(),
  artistName: z.string(),
  channelSlug: z.string(),
  bannerUrl: z.string().nullable(),
  durationSec: z.number().int().nullable(),
})

export const AdminFilePatchSchema = z.object({
  title: z.string().max(200).optional(),
  genre: z.string().nullable().optional(),
  genreCustom: z.string().nullable().optional(),
  contentType: z.enum(SOUND_CONTENT_TYPES).optional(),
  isPublic: z.boolean().optional(),
})

export type AdminFilePatch = z.infer<typeof AdminFilePatchSchema>
