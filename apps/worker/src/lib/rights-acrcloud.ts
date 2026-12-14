// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { execFile } from 'node:child_process'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { identifyAcrcloudAudioSample, type AcrcloudTrackMatch } from '@tahti/shared'
import { readSecret } from './read-secret.js'

const execFileAsync = promisify(execFile)
const SAMPLE_SEC = 12

function acrcloudConfig() {
  if (process.env.ACRCLOUD_ENABLED !== 'true') return null
  const accessKey = readSecret('ACRCLOUD_ACCESS_KEY', 'ACRCLOUD_ACCESS_KEY_FILE') ?? ''
  const accessSecret = readSecret('ACRCLOUD_ACCESS_SECRET', 'ACRCLOUD_ACCESS_SECRET_FILE') ?? ''
  if (!accessKey.trim() || !accessSecret.trim()) return null
  return {
    host: process.env.ACRCLOUD_HOST ?? 'identify-eu-west-1.acrcloud.com',
    accessKey,
    accessSecret,
  }
}

/** Where to take the 12 s samples: early, middle and late, so a new intro can't hide a lifted track. */
export function acrcloudSampleOffsets(durationSec: number): number[] {
  if (durationSec <= SAMPLE_SEC * 3) return [0]
  return [0.2, 0.5, 0.8].map((at) =>
    Math.floor(Math.min(durationSec - SAMPLE_SEC, durationSec * at)),
  )
}

/**
 * Best ACRCloud match across samples of the file, or `undefined` when
 * ACRCloud is not configured (ACRCLOUD_ENABLED plus keys). Best-effort: a
 * failed sample counts as no match, AcoustID stays the primary check.
 */
export async function identifyWithAcrcloud(
  inputPath: string,
  durationSec: number,
  tmpDir: string,
): Promise<AcrcloudTrackMatch | null | undefined> {
  const config = acrcloudConfig()
  if (!config) return undefined
  let best: AcrcloudTrackMatch | null = null
  for (const [index, offset] of acrcloudSampleOffsets(durationSec).entries()) {
    const samplePath = join(tmpDir, `acr-sample-${index}.wav`)
    try {
      await execFileAsync('ffmpeg', [
        '-v',
        'error',
        '-ss',
        String(offset),
        '-t',
        String(SAMPLE_SEC),
        '-i',
        inputPath,
        '-ac',
        '1',
        '-ar',
        '8000',
        '-y',
        samplePath,
      ])
      const match = await identifyAcrcloudAudioSample(await readFile(samplePath), config)
      if (match && (!best || match.score > best.score)) best = match
    } catch {
      continue
    } finally {
      await rm(samplePath, { force: true })
    }
  }
  return best
}
