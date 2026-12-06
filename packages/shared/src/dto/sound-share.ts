// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'

export const SoundShareViewSchema = z.object({
  id: z.string(),
  granteeUsername: z.string().nullable(),
  token: z.string(),
  permission: z.string(),
  expiresAt: z.string().nullable(),
  createdAt: z.string(),
})

export const SoundShareListSchema = z.object({
  shares: z.array(SoundShareViewSchema),
})

export const SoundShareEventSchema = z.object({
  id: z.string(),
  actorId: z.string().nullable(),
  meta: z.unknown(),
  createdAt: z.string(),
})

export const SoundShareEventsSchema = z.object({
  events: z.array(SoundShareEventSchema),
})

export type SoundShareView = z.infer<typeof SoundShareViewSchema>
export type SoundShareList = z.infer<typeof SoundShareListSchema>
export type SoundShareEvents = z.infer<typeof SoundShareEventsSchema>
