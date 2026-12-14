// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>
import { z } from 'zod'

export const RadioShowSlotSchema = z.object({
  /** 0 = Monday … 6 = Sunday, Europe/Helsinki. */
  dayOfWeek: z.number().int().min(0).max(6),
  startMinute: z.number().int().min(0).max(1439),
  durationMinutes: z.number().int().min(15).max(720),
})
export type RadioShowSlot = z.infer<typeof RadioShowSlotSchema>

export const RadioShowOnAirSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  coverUrl: z.string().nullable(),
  endsAt: z.string(),
})
export type RadioShowOnAir = z.infer<typeof RadioShowOnAirSchema>

export const RadioShowAiringSchema = z.object({
  showId: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  coverUrl: z.string().nullable(),
  startsAt: z.string(),
  endsAt: z.string(),
})

export const RadioShowPublicSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  coverUrl: z.string().nullable(),
  slots: z.array(RadioShowSlotSchema),
})

/** A station's named shows: the one whose slot is running, the next
 * airings across all of them, and the list. */
export const RadioShowsResponseSchema = z.object({
  onAir: RadioShowOnAirSchema.nullable(),
  upcoming: z.array(RadioShowAiringSchema),
  shows: z.array(RadioShowPublicSchema),
})
export type RadioShowsResponse = z.infer<typeof RadioShowsResponseSchema>

export const AdminRadioShowSchema = RadioShowPublicSchema.extend({
  soundIds: z.array(z.string()),
  genres: z.array(z.string()),
  tags: z.array(z.string()),
  bpmMin: z.number().int().nullable(),
  bpmMax: z.number().int().nullable(),
  tracks: z.array(z.object({ id: z.string(), title: z.string(), artistName: z.string() })),
})
export type AdminRadioShow = z.infer<typeof AdminRadioShowSchema>

export const AdminRadioShowListSchema = z.object({ shows: z.array(AdminRadioShowSchema) })

export const AdminRadioShowBodySchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(500).nullable().optional(),
    coverUrl: z.string().url().max(2000).nullable().optional(),
    soundIds: z.array(z.string().min(1)).max(500).default([]),
    genres: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
    tags: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
    bpmMin: z.number().int().min(20).max(300).nullable().optional(),
    bpmMax: z.number().int().min(20).max(300).nullable().optional(),
    slots: z.array(RadioShowSlotSchema).max(50).default([]),
  })
  .refine((body) => body.bpmMin == null || body.bpmMax == null || body.bpmMin <= body.bpmMax, {
    message: 'bpmMin must not exceed bpmMax',
    path: ['bpmMin'],
  })
export type AdminRadioShowBody = z.infer<typeof AdminRadioShowBodySchema>

export const InternetRadioHistorySchema = z.object({
  plays: z.array(
    z.object({
      title: z.string().nullable(),
      artist: z.string().nullable(),
      playedAt: z.string(),
    }),
  ),
})
export type InternetRadioHistory = z.infer<typeof InternetRadioHistorySchema>
