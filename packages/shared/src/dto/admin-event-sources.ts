// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'

export const ADMIN_EVENT_SOURCE_KINDS = [
  'directory',
  'discord-server',
  'discord-channel',
  'calendar',
] as const

export const AdminEventSourceSchema = z.object({
  kind: z.enum(ADMIN_EVENT_SOURCE_KINDS),
  /** The import tag, Discord id or calendar host; stable per source. */
  id: z.string(),
  label: z.string(),
  /** False for a source that imported events earlier but is no longer set up. */
  configured: z.boolean(),
  total: z.number().int().nonnegative(),
  upcoming: z.number().int().nonnegative(),
  lastImportedAt: z.string().datetime().nullable(),
})
export type AdminEventSource = z.infer<typeof AdminEventSourceSchema>

export const AdminEventSourcesResponseSchema = z.object({
  sources: z.array(AdminEventSourceSchema),
})
export type AdminEventSourcesResponse = z.infer<typeof AdminEventSourcesResponseSchema>
