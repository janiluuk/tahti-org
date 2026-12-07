// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { extractWaveformPeaks } from './waveform.js'

/** The track-row waveform must exist before a sound goes READY: when the raw
 * upload gave none (odd container, ffmpeg hiccup), read it again from the
 * encoded copy we just made. */
export async function rowPeaksOrRetry(
  peaks: number[] | null,
  encodedPath: string,
): Promise<number[] | null> {
  if (peaks && peaks.length > 0) return peaks
  return (await extractWaveformPeaks(encodedPath)) ?? peaks
}
