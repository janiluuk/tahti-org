// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { Job } from 'bullmq'
import { mkdtemp, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ffmpeg from 'fluent-ffmpeg'
import { prisma } from '@tahti/db'
import { downloadToFile, uploadFile } from '../lib/minio.js'

export interface RenderAnnouncementTrimPayload {
  clipId: string
  sourceKey: string
  outputKeyPrefix: string
  startSec: number
  endSec: number
  fadeInSec: number
  fadeOutSec: number
  editorToken?: string
  normalize?: boolean
  removeRumble?: boolean
  compress?: boolean
  deEss?: boolean
  warmth?: boolean
  clarity?: boolean
}

export function announcementFilters(settings: RenderAnnouncementTrimPayload): string[] {
  const filters: string[] = []
  if (settings.removeRumble) filters.push('highpass=f=80')
  if (settings.warmth) filters.push('equalizer=f=180:t=q:w=0.7:g=2')
  if (settings.clarity) filters.push('equalizer=f=3000:t=q:w=0.8:g=2')
  if (settings.compress)
    filters.push('acompressor=threshold=0.125:ratio=3:attack=10:release=150:makeup=1')
  if (settings.deEss) filters.push('deesser=i=0.4:m=0.5:f=0.5')
  if (settings.normalize) filters.push('loudnorm=I=-14:TP=-1.5:LRA=11')
  if (settings.fadeInSec > 0) filters.push(`afade=t=in:st=0:d=${settings.fadeInSec}`)
  if (settings.fadeOutSec > 0)
    filters.push(
      `afade=t=out:st=${settings.endSec - settings.startSec - settings.fadeOutSec}:d=${settings.fadeOutSec}`,
    )
  return filters
}

// libmp3lame accepts only the MPEG-1/2/2.5 sample rates.
const MP3_SAMPLE_RATES = new Set([8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000])

export function broadcastSampleRate(sourceRate: number): number {
  return MP3_SAMPLE_RATES.has(sourceRate) ? sourceRate : 48000
}

function runFfmpeg(command: ffmpeg.FfmpegCommand, outputPath: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    command
      .on('error', reject)
      .on('end', () => resolve())
      .save(outputPath)
  })
}

/**
 * Renders the edit from the untouched original into a lossless FLAC master at
 * the source sample rate, then encodes the broadcast MP3 from that master.
 */
export async function renderAnnouncementAudio(
  inputPath: string,
  masterPath: string,
  broadcastPath: string,
  settings: RenderAnnouncementTrimPayload,
): Promise<number> {
  const metadata = await new Promise<ffmpeg.FfprobeData>((resolve, reject) => {
    ffmpeg.ffprobe(inputPath, (error, data) => (error ? reject(error) : resolve(data)))
  })
  const audio = metadata.streams.find((s) => s.codec_type === 'audio')
  const duration = Number(metadata.format.duration)
  const sampleRate = Number(audio?.sample_rate)
  if (
    !audio ||
    !Number.isFinite(duration) ||
    !sampleRate ||
    duration > 600.1 ||
    settings.endSec > duration + 0.05
  ) {
    throw new Error('The selected region is outside a valid audio clip (maximum 10 minutes).')
  }
  if (
    !(settings.endSec > settings.startSec) ||
    settings.startSec < 0 ||
    settings.fadeInSec + settings.fadeOutSec > settings.endSec - settings.startSec
  ) {
    throw new Error('Invalid trim or fade settings')
  }
  let master = ffmpeg(inputPath)
    .noVideo()
    .setStartTime(settings.startSec)
    .duration(settings.endSec - settings.startSec)
  const filters = announcementFilters(settings)
  if (filters.length) master = master.audioFilters(filters)
  // The filters run in float; s32 makes the FLAC encoder keep 24-bit samples.
  await runFfmpeg(
    master
      .audioCodec('flac')
      .outputOptions(['-sample_fmt', 's32'])
      .audioFrequency(sampleRate)
      .format('flac'),
    masterPath,
  )
  await runFfmpeg(
    ffmpeg(masterPath)
      .noVideo()
      .audioCodec('libmp3lame')
      .audioBitrate(192)
      .audioFrequency(broadcastSampleRate(sampleRate))
      .format('mp3'),
    broadcastPath,
  )
  return Math.round(settings.endSec - settings.startSec)
}

export async function processRenderAnnouncementTrimJob(job: Job): Promise<void> {
  const settings = job.data as RenderAnnouncementTrimPayload
  const { clipId, sourceKey, outputKeyPrefix, editorToken } = settings
  const where = { id: clipId, ...(editorToken ? { renderToken: editorToken } : {}) }
  const { count } = await prisma.announcementClip.updateMany({
    where,
    data: editorToken ? { draftStatus: 'PROCESSING' } : { renderStatus: 'PROCESSING' },
  })
  if (!count) return
  const tmpDir = await mkdtemp(join(tmpdir(), 'tahti-announcement-trim-'))
  const renderId = randomUUID()
  const masterKey = `${outputKeyPrefix}/${renderId}.flac`
  const broadcastKey = `${outputKeyPrefix}/${renderId}.mp3`
  try {
    const inputPath = join(tmpDir, 'input')
    const masterPath = join(tmpDir, 'master.flac')
    const broadcastPath = join(tmpDir, 'broadcast.mp3')
    await downloadToFile(sourceKey, inputPath)
    const durationSec = await renderAnnouncementAudio(
      inputPath,
      masterPath,
      broadcastPath,
      settings,
    )
    await uploadFile(masterKey, masterPath, 'audio/flac')
    await uploadFile(broadcastKey, broadcastPath, 'audio/mpeg')
    await prisma.announcementClip.updateMany({
      where,
      data: editorToken
        ? {
            draftAudioKey: broadcastKey,
            draftMasterAudioKey: masterKey,
            draftDurationSec: durationSec,
            draftStatus: 'READY',
          }
        : {
            audioKey: broadcastKey,
            masterAudioKey: masterKey,
            durationSec,
            renderStatus: 'READY',
          },
    })
  } catch (error) {
    await prisma.announcementClip.updateMany({
      where,
      data: editorToken ? { draftStatus: 'ERROR' } : { renderStatus: 'ERROR' },
    })
    throw error
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
}
