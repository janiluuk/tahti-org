// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'

/** Board: hide an imported city listing from every public list, or show it
 * again. Artists' own events are not editable here. */
export const AdminEventListingPatchSchema = z.object({
  hidden: z.boolean(),
})

export const AdminEventListingResponseSchema = z.object({
  id: z.string(),
  status: z.enum(['DRAFT', 'PUBLISHED', 'CANCELLED']),
  hidden: z.boolean(),
})

export const AdminEventImportQueuedSchema = z.object({
  queued: z.literal(true),
  jobId: z.string(),
})
