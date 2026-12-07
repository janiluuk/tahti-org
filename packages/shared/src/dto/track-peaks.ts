// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'

export const TRACK_PEAKS_MAX_IDS = 60
export const TRACK_PEAKS_DEFAULT_BUCKETS = 200
export const TRACK_PEAKS_MAX_BUCKETS = 600

export const TrackPeaksQuerySchema = z.object({
  ids: z
    .string()
    .transform((raw) => [
      ...new Set(
        raw
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean),
      ),
    ])
    .pipe(z.array(z.string().min(1).max(64)).min(1).max(TRACK_PEAKS_MAX_IDS)),
  buckets: z.coerce
    .number()
    .int()
    .min(16)
    .max(TRACK_PEAKS_MAX_BUCKETS)
    .default(TRACK_PEAKS_DEFAULT_BUCKETS),
})

export const TrackPeaksResponseSchema = z.object({
  peaks: z.record(z.string(), z.array(z.number())),
})

export type TrackPeaksResponse = z.infer<typeof TrackPeaksResponseSchema>

/** Max-pools a waveform down to `buckets` values so a list of rows stays small;
 * a waveform already that short is returned as is. */
export function downsamplePeaks(peaks: number[], buckets: number): number[] {
  if (peaks.length <= buckets) return peaks
  const out: number[] = []
  for (let i = 0; i < buckets; i++) {
    const start = Math.floor((i * peaks.length) / buckets)
    const end = Math.max(start + 1, Math.floor(((i + 1) * peaks.length) / buckets))
    let max = 0
    for (let j = start; j < end; j++) max = Math.max(max, Math.abs(peaks[j] ?? 0))
    out.push(Math.round(max * 1000) / 1000)
  }
  return out
}
