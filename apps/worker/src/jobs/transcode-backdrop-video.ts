// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { Job } from 'bullmq'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import {
  BACKDROP_VIDEO_HEIGHTS,
  backdropVideoPosterKey,
  backdropVideoRenditionKey,
  isBackdropVideoRenditionKey,
  isBackgroundVideoOriginalKey,
  isVideoKey,
  type BackdropVideoHeight,
} from '@tahti/shared'
import { downloadToFile, objectByteSize, uploadFile } from '../lib/minio.js'

const execFileAsync = promisify(execFile)

export const BACKDROP_KEY_PREFIX = 'channel-backdrops/'
export const BACKDROP_VIDEO_MAX_DURATION_SEC = 120
const MAX_SOURCE_DIMENSION = 8192
/** Uploads are capped far lower at /complete; this only guards the worker
 * against legacy objects picked up by the backfill. */
const MAX_SOURCE_BYTES = 300 * 1024 * 1024
const POSTER_HEIGHT = 720
const POSTER_OFFSET_SEC = 0.5
const CRF = 26
const MAXRATE_KBPS: Record<BackdropVideoHeight, number> = { 720: 2500, 1080: 5000 }

export interface FfprobeStream {
  codec_type?: string
  width?: number
  height?: number
  duration?: string | number
  tags?: { rotate?: string | number }
  side_data_list?: Array<{ rotation?: number | string }>
}

export interface FfprobeOutput {
  streams?: FfprobeStream[]
  format?: { duration?: string | number }
}

/** Display dimensions (rotation applied) and duration of a usable source. */
export interface BackdropVideoProbe {
  width: number
  height: number
  durationSec: number
}

export type BackdropProbeVerdict =
  { ok: true; probe: BackdropVideoProbe } | { ok: false; reason: string }

function rotationDegrees(stream: FfprobeStream): number {
  const fromSideData = stream.side_data_list?.find((d) => d.rotation !== undefined)?.rotation
  const raw = fromSideData ?? stream.tags?.rotate ?? 0
  const degrees = Number(raw)
  return Number.isFinite(degrees) ? degrees : 0
}

export function evaluateBackdropProbe(data: FfprobeOutput): BackdropProbeVerdict {
  const video = data.streams?.find((s) => s.codec_type === 'video')
  if (!video) return { ok: false, reason: 'no video stream' }

  const codedWidth = Number(video.width)
  const codedHeight = Number(video.height)
  if (!(codedWidth > 0) || !(codedHeight > 0)) return { ok: false, reason: 'missing dimensions' }
  if (codedWidth > MAX_SOURCE_DIMENSION || codedHeight > MAX_SOURCE_DIMENSION) {
    return { ok: false, reason: `dimensions ${codedWidth}x${codedHeight} too large` }
  }

  const durationSec = Number(data.format?.duration ?? video.duration)
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    return { ok: false, reason: 'missing duration' }
  }

  // ffmpeg auto-rotates on decode, so the output height follows the display
  // orientation, not the coded frame.
  const quarterTurn = Math.abs(rotationDegrees(video)) % 180 === 90
  return {
    ok: true,
    probe: {
      width: quarterTurn ? codedHeight : codedWidth,
      height: quarterTurn ? codedWidth : codedHeight,
      durationSec,
    },
  }
}

/** Target height capped at the source height and rounded down to even, as
 * libx264 with yuv420p requires. */
export function backdropOutputHeight(sourceHeight: number, targetHeight: number): number {
  const height = Math.min(targetHeight, Math.floor(sourceHeight))
  return Math.max(2, height - (height % 2))
}

const COMMON_ARGS = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y']

export function buildBackdropRenditionArgs(opts: {
  inputPath: string
  outputPath: string
  probe: BackdropVideoProbe
  height: BackdropVideoHeight
}): string[] {
  const outHeight = backdropOutputHeight(opts.probe.height, opts.height)
  const maxrate = MAXRATE_KBPS[opts.height]
  return [
    ...COMMON_ARGS,
    '-t',
    String(BACKDROP_VIDEO_MAX_DURATION_SEC),
    '-i',
    opts.inputPath,
    '-map',
    '0:v:0',
    '-an',
    '-sn',
    '-dn',
    // Phone recordings carry GPS location and device tags in container metadata.
    '-map_metadata',
    '-1',
    '-vf',
    `scale=-2:${outHeight}`,
    '-fpsmax',
    '30',
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    String(CRF),
    '-maxrate',
    `${maxrate}k`,
    '-bufsize',
    `${maxrate * 2}k`,
    '-profile:v',
    'high',
    '-level:v',
    '4.1',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    '-f',
    'mp4',
    opts.outputPath,
  ]
}

export function buildBackdropPosterArgs(opts: {
  inputPath: string
  outputPath: string
  probe: BackdropVideoProbe
}): string[] {
  const offsetSec = opts.probe.durationSec > POSTER_OFFSET_SEC * 2 ? POSTER_OFFSET_SEC : 0
  const outHeight = backdropOutputHeight(opts.probe.height, POSTER_HEIGHT)
  return [
    ...COMMON_ARGS,
    '-ss',
    String(offsetSec),
    '-i',
    opts.inputPath,
    '-map',
    '0:v:0',
    '-map_metadata',
    '-1',
    '-frames:v',
    '1',
    '-vf',
    `scale=-2:${outHeight}`,
    '-q:v',
    '3',
    '-f',
    'image2',
    opts.outputPath,
  ]
}

export interface BackdropVideoDeps {
  objectByteSize: (key: string) => Promise<number | null>
  downloadToFile: (key: string, destPath: string) => Promise<void>
  uploadFile: (key: string, srcPath: string, contentType: string) => Promise<void>
  probe: (path: string) => Promise<FfprobeOutput>
  ffmpeg: (args: string[]) => Promise<void>
  makeTmpDir: () => Promise<string>
  removeTmpDir: (dir: string) => Promise<void>
}

export type BackdropTranscodeResult =
  { status: 'done'; outputs: string[] } | { status: 'skipped'; reason: string }

const defaultDeps: BackdropVideoDeps = {
  objectByteSize,
  downloadToFile,
  uploadFile,
  probe: async (path) => {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', path],
      { maxBuffer: 8 * 1024 * 1024 },
    )
    return JSON.parse(stdout) as FfprobeOutput
  },
  ffmpeg: async (args) => {
    await execFileAsync('ffmpeg', args, { maxBuffer: 8 * 1024 * 1024 })
  },
  makeTmpDir: () => mkdtemp(join(tmpdir(), 'tahti-backdrop-video-')),
  removeTmpDir: (dir) => rm(dir, { recursive: true, force: true }),
}

function logLine(fields: Record<string, unknown>, msg: string): void {
  console.log(JSON.stringify({ ...fields, msg, component: 'transcode-backdrop-video' }))
}

export function isBackdropVideoOriginalKey(key: string): boolean {
  return key.startsWith(BACKDROP_KEY_PREFIX) && isVideoKey(key) && !isBackdropVideoRenditionKey(key)
}

/**
 * Writes the 720p and 1080p MP4 renditions and the poster for one original.
 * Invalid input resolves as `skipped` instead of throwing, so BullMQ does not
 * retry a file that can never succeed; ffmpeg or storage failures still throw.
 */
export async function transcodeBackdropVideo(
  key: string,
  deps: BackdropVideoDeps = defaultDeps,
): Promise<BackdropTranscodeResult> {
  const startedAt = Date.now()
  const skip = (reason: string): BackdropTranscodeResult => {
    logLine({ key, reason }, `backdrop video skipped: ${reason}`)
    return { status: 'skipped', reason }
  }

  if (!isBackgroundVideoOriginalKey(key)) return skip('not a background video original')
  const sizeBytes = await deps.objectByteSize(key)
  if (sizeBytes === null) return skip('source missing')
  if (sizeBytes > MAX_SOURCE_BYTES) return skip(`source too large (${sizeBytes} bytes)`)

  const tmpDir = await deps.makeTmpDir()
  try {
    const inputPath = join(tmpDir, 'source')
    await deps.downloadToFile(key, inputPath)

    let probed: FfprobeOutput
    try {
      probed = await deps.probe(inputPath)
    } catch {
      return skip('unreadable media')
    }
    const verdict = evaluateBackdropProbe(probed)
    if (!verdict.ok) return skip(verdict.reason)
    const { probe } = verdict

    const outputs: Array<{ key: string; path: string; contentType: string }> = []
    for (const height of BACKDROP_VIDEO_HEIGHTS) {
      const outputPath = join(tmpDir, `h${height}.mp4`)
      await deps.ffmpeg(buildBackdropRenditionArgs({ inputPath, outputPath, probe, height }))
      outputs.push({
        key: backdropVideoRenditionKey(key, height),
        path: outputPath,
        contentType: 'video/mp4',
      })
    }
    const posterPath = join(tmpDir, 'poster.jpg')
    await deps.ffmpeg(buildBackdropPosterArgs({ inputPath, outputPath: posterPath, probe }))
    outputs.push({ key: backdropVideoPosterKey(key), path: posterPath, contentType: 'image/jpeg' })

    // The backfill treats an existing .h720.mp4 as "all renditions written",
    // so it is uploaded last.
    const markerKey = backdropVideoRenditionKey(key, 720)
    outputs.sort((a, b) => Number(a.key === markerKey) - Number(b.key === markerKey))
    for (const output of outputs) {
      await deps.uploadFile(output.key, output.path, output.contentType)
    }

    logLine(
      { key, width: probe.width, height: probe.height, elapsedMs: Date.now() - startedAt },
      `backdrop video renditions written for ${key}`,
    )
    return { status: 'done', outputs: outputs.map((o) => o.key) }
  } finally {
    await deps.removeTmpDir(tmpDir)
  }
}

export async function processTranscodeBackdropVideoJob(job: Job): Promise<BackdropTranscodeResult> {
  const { key } = job.data as { key?: unknown }
  if (typeof key !== 'string') {
    logLine({ jobId: job.id }, 'backdrop video job without a key')
    return { status: 'skipped', reason: 'missing key' }
  }
  return transcodeBackdropVideo(key)
}
