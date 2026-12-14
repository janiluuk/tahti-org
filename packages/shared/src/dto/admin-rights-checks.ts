// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'

export const RIGHTS_CHECK_OUTCOMES = ['CLEAN', 'MATCH', 'SIGNALS', 'UNCHECKED', 'ERROR'] as const

export const AdminRightsCheckListQuerySchema = z.object({
  /** `held`: blocking checks not cleared yet; `review`: matches and clues; `all`. */
  view: z.enum(['held', 'review', 'all']).default('held'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
})

export const AdminRightsCheckSchema = z.object({
  id: z.string(),
  subjectType: z.enum(['SOUND', 'SOUND_VERSION', 'RELEASE_TRACK']),
  subjectId: z.string(),
  soundId: z.string().nullable(),
  title: z.string(),
  contentType: z.string().nullable(),
  provider: z.string(),
  outcome: z.enum(RIGHTS_CHECK_OUTCOMES),
  blocking: z.boolean(),
  topScore: z.number().nullable(),
  match: z
    .object({
      title: z.string().nullable(),
      artist: z.string().nullable(),
      recordingId: z.string().nullable(),
    })
    .nullable(),
  signals: z.object({
    isrc: z.string().nullable(),
    label: z.string().nullable(),
    storeMarkers: z.array(z.string()),
  }),
  owner: z.object({ username: z.string(), displayName: z.string() }).nullable(),
  rightsState: z.enum(['UNCHECKED', 'CHECKING', 'CLEAR', 'HELD', 'CLEARED']).nullable(),
  clearedAt: z.string().nullable(),
  createdAt: z.string(),
})

export const AdminRightsCheckListSchema = z.object({
  items: z.array(AdminRightsCheckSchema),
  /** Scans in the last 30 days by outcome. */
  counts: z.record(z.enum(RIGHTS_CHECK_OUTCOMES), z.number().int()),
  heldCount: z.number().int(),
  checkingCount: z.number().int(),
})

export const AdminRightsCheckIdParamSchema = z.object({ id: z.string().min(1) })

export const AdminRightsCheckClearSchema = z.object({ cleared: z.literal(true) })

export type AdminRightsCheck = z.infer<typeof AdminRightsCheckSchema>
export type AdminRightsCheckList = z.infer<typeof AdminRightsCheckListSchema>
