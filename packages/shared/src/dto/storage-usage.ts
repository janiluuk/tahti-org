// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'

export const StorageBucketUsageSchema = z.object({
  name: z.string(),
  usedBytes: z.number(),
  objects: z.number(),
  sentBytes: z.number().nullable(),
  receivedBytes: z.number().nullable(),
})

/** One self-hosted MinIO (cdn.tahti.live on vimage, tahti.local). Traffic
 * counters run from `countingSince` (MinIO start), not a calendar period. */
export const MinioBackendUsageSchema = z.object({
  id: z.string(),
  label: z.string(),
  reachable: z.boolean(),
  error: z.string().nullable(),
  capacityBytes: z.number().nullable(),
  freeBytes: z.number().nullable(),
  usedBytes: z.number().nullable(),
  objects: z.number().nullable(),
  sentBytes: z.number().nullable(),
  receivedBytes: z.number().nullable(),
  requests: z.number().nullable(),
  countingSince: z.string().nullable(),
  buckets: z.array(StorageBucketUsageSchema),
})

export const R2DailyUsageSchema = z.object({
  date: z.string(),
  classARequests: z.number(),
  classBRequests: z.number(),
  servedBytes: z.number(),
})

export const R2UsageSchema = z.object({
  configured: z.boolean(),
  error: z.string().nullable(),
  usedBytes: z.number().nullable(),
  objects: z.number().nullable(),
  buckets: z.array(StorageBucketUsageSchema),
  days: z.array(R2DailyUsageSchema),
  /** Rough monthly bill in USD from list prices after the free tier. */
  estimatedMonthlyUsd: z.number().nullable(),
})

export const AdminStorageUsageSchema = z.object({
  generatedAt: z.string(),
  minio: z.array(MinioBackendUsageSchema),
  r2: R2UsageSchema,
})

export type MinioBackendUsage = z.infer<typeof MinioBackendUsageSchema>
export type R2Usage = z.infer<typeof R2UsageSchema>
export type AdminStorageUsage = z.infer<typeof AdminStorageUsageSchema>
