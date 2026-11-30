// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'

const Count = z.number().int().nonnegative()
const Rate = z.number().min(0).max(1).nullable()

const PeriodCountSchema = z.object({
  total: Count,
  last7d: Count,
  previous7d: Count,
  period: Count,
  previousPeriod: Count,
})

const DailyPointSchema = z.object({
  date: z.string(),
  count: Count,
})

/** Board adoption dashboard: how new people register and publish their first tracks. */
export const AdminAdoptionStatsSchema = z.object({
  days: z.number().int().min(1),
  registrations: PeriodCountSchema.extend({
    series: z.array(DailyPointSchema),
  }),
  uploads: PeriodCountSchema.extend({
    series: z.array(DailyPointSchema),
    privateInPeriod: Count,
    failedInPeriod: Count,
  }),
  uploaders: z.object({
    activeInPeriod: Count,
    newInPeriod: Count,
    repeatInPeriod: Count,
  }),
  funnel: z.object({
    registered: Count,
    verified: Count,
    uploaded: Count,
    published: Count,
  }),
  activation: z.object({
    cohortSize: Count,
    uploadedWithin7d: Count,
    rate: Rate,
    medianHoursToFirstUpload: z.number().nonnegative().nullable(),
  }),
  verificationRate: Rate,
  listens: z.object({
    last7d: Count,
    previous7d: Count,
  }),
})

export type AdminAdoptionStats = z.infer<typeof AdminAdoptionStatsSchema>
