// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { Job } from 'bullmq'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ffmpeg from 'fluent-ffmpeg'
import {
  notifyJobOutcome,
  prisma,
  Prisma,
  syncActiveVersionToItem,
  type JobOutcome,
} from '@tahti/db'
import { enqueueRightsScan } from '../lib/queue.js'
import { isFinalAttempt } from '../lib/sound-processing-error.js'
import {
  chooseLossyOutputBitrateKbps,
  isLosslessCodec,
  isLosslessSource,
  sourceFormatLabel,
} from '@tahti/shared'
import { downloadSourceCached } from '../lib/source-cache.js'
import { uploadFile } from '../lib/minio.js'
import { extractWaveformPeaks } from '../lib/waveform.js'
import { rowPeaksOrRetry } from '../lib/row-peaks.js'
import { pruneSoundRevisions } from '../lib/sound-version-retention.js'

function logLine(fields: Record<string, unknown>, msg: string): void {
  console.log(JSON.stringify({ ...fields, msg, component: 'transcode-version' }))
}

function ffprobeFormat(filePath: string): Promise<{
  duration: number
  format: string
  codec: string | null
  bitrateKbps: number | null
  sampleRateHz: number | null
  bitDepth: number | null
  channels: number | null
}> {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(filePath, (err, metadata) => {
      if (err) return reject(err)
      const fmt = (metadata.format.format_name ?? '').split(',')[0]
      const stream = metadata.streams.find((s) => s.codec_type === 'audio')
      const rawBitrate = stream?.bit_rate ?? metadata.format.bit_rate
      const bitrateKbps = rawBitrate ? Math.round(Number(rawBitrate) / 1000) : null
      const toIntOrNull = (value: unknown): number | null => {
        const parsed = Number(value)
        return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : null
      }
      resolve({
        duration: Math.round(metadata.format.duration ?? 0),
        format: fmt,
        codec: stream?.codec_name ?? null,
        bitrateKbps,
        sampleRateHz: toIntOrNull(stream?.sample_rate),
        bitDepth: toIntOrNull(stream?.bits_per_raw_sample ?? stream?.bits_per_sample),
        channels: toIntOrNull(stream?.channels),
      })
    })
  })
}

function ffmpegToMp3(inputPath: string, outputPath: string, bitrateKbps: number): Promise<void> {
  return new Promise((resolve, reject) => {
    ffmpeg(inputPath)
      .audioFilters('loudnorm=I=-14:TP=-1.5:LRA=11:print_format=none')
      .audioBitrate(`${bitrateKbps}k`)
      .format('mp3')
      .on('error', reject)
      .on('end', () => resolve())
      .save(outputPath)
  })
}

function ffmpegToFlac(inputPath: string, outputPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    ffmpeg(inputPath)
      .audioCodec('flac')
      .audioFrequency(44100)
      .audioChannels(2)
      .audioFilters('loudnorm=I=-14:TP=-1.5:LRA=11:print_format=none')
      .outputOptions(['-sample_fmt', 's16', '-af', 'aresample=resampler=soxr:precision=28'])
      .format('flac')
      .on('error', reject)
      .on('end', () => resolve())
      .save(outputPath)
  })
}

/** What the artist is told when a new version of a track can't be processed. */
export function soundVersionFailedNotice(version: {
  versionNumber: number
  sound: { id: string; title: string; channel: { userId: string } }
}): JobOutcome {
  return {
    userId: version.sound.channel.userId,
    outcome: 'failed',
    title: `Version ${version.versionNumber} of "${version.sound.title}" could not be processed`,
    body: 'The track keeps playing its current version. Upload the new one again.',
    fi: {
      title: `Kappaleen "${version.sound.title}" versiota ${version.versionNumber} ei voitu käsitellä`,
      body: 'Kappale soittaa yhä nykyistä versiotaan. Lataa uusi versio uudelleen.',
    },
    url: `/studio/sounds/${version.sound.id}`,
  }
}

export async function processTranscodeVersionJob(job: Job): Promise<void> {
  const { versionId } = job.data as { versionId: string }
  const startedAt = Date.now()

  const version = await prisma.soundVersion.findUnique({
    where: { id: versionId },
    include: {
      sound: { include: { channel: { select: { slug: true, userId: true } } } },
    },
  })

  if (!version) throw new Error(`SoundVersion ${versionId} not found`)

  await prisma.soundVersion.update({
    where: { id: versionId },
    data: { status: 'PROCESSING' },
  })

  const tmpDir = await mkdtemp(join(tmpdir(), 'tahti-vtranscode-'))
  const itemId = version.soundId
  const slug = version.sound.channel.slug

  logLine({ itemId, versionId }, `sound item ${itemId} version ${versionId} transcode starting`)

  let targetFormat: 'flac' | 'mp3' = 'mp3'

  try {
    const rawPath = join(tmpDir, 'raw_input')
    await downloadSourceCached(version.rawKey, rawPath)

    const sourceMeta = await ffprobeFormat(rawPath)
    const lossless = isLosslessSource(sourceMeta.format) || isLosslessCodec(sourceMeta.codec)
    // New audio: a failed extraction must not leave the previous audio's waveform.
    const firstPeaks = await extractWaveformPeaks(rawPath)
    const sourceFormat = sourceFormatLabel(sourceMeta.codec)

    if (lossless) {
      targetFormat = 'flac'
      const flacPath = join(tmpDir, 'output.flac')
      await ffmpegToFlac(rawPath, flacPath)
      const peaks = (await rowPeaksOrRetry(firstPeaks, flacPath)) ?? Prisma.DbNull
      const flacKey = `flac/${slug}/${itemId}-v${version.versionNumber}.flac`
      await uploadFile(flacKey, flacPath, 'audio/flac')

      await prisma.soundVersion.update({
        where: { id: versionId },
        data: {
          status: 'READY',
          flacKey,
          mp3Key: null,
          durationSec: sourceMeta.duration,
          peaks,
          sourceFormat,
          sourceBitrateKbps: null,
          sourceSampleRateHz: sourceMeta.sampleRateHz,
          sourceBitDepth: sourceMeta.bitDepth,
          sourceChannels: sourceMeta.channels,
        },
      })
    } else {
      // Never re-encode louder than the source bitrate (no upscaling) and
      // never quietly downgrade an already-lossy source either.
      const outputBitrateKbps = chooseLossyOutputBitrateKbps(sourceMeta.bitrateKbps)
      const mp3Path = join(tmpDir, 'output.mp3')
      await ffmpegToMp3(rawPath, mp3Path, outputBitrateKbps)
      const peaks = (await rowPeaksOrRetry(firstPeaks, mp3Path)) ?? Prisma.DbNull
      const mp3Key = `mp3/${slug}/${itemId}-v${version.versionNumber}.mp3`
      await uploadFile(mp3Key, mp3Path, 'audio/mpeg')

      await prisma.soundVersion.update({
        where: { id: versionId },
        data: {
          status: 'READY',
          mp3Key,
          durationSec: sourceMeta.duration,
          peaks,
          sourceFormat,
          sourceBitrateKbps: sourceMeta.bitrateKbps,
          sourceSampleRateHz: sourceMeta.sampleRateHz,
          sourceBitDepth: sourceMeta.bitDepth,
          sourceChannels: sourceMeta.channels,
        },
      })
    }

    if (version.isActive) {
      await syncActiveVersionToItem(prisma, itemId)
    }
    await enqueueRightsScan('SOUND_VERSION', versionId)
    await pruneSoundRevisions(prisma, itemId)
    logLine(
      { itemId, versionId, targetFormat, elapsedMs: Date.now() - startedAt },
      `sound item ${itemId} version ${versionId} transcode to ${targetFormat} done in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
    )
  } catch (err) {
    await prisma.soundVersion.update({
      where: { id: versionId },
      data: { status: 'ERROR' },
    })
    if (isFinalAttempt(job)) await notifyJobOutcome(prisma, soundVersionFailedNotice(version))
    logLine(
      {
        itemId,
        versionId,
        elapsedMs: Date.now() - startedAt,
        error: err instanceof Error ? err.message : String(err),
      },
      `sound item ${itemId} version ${versionId} transcode failed after ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
    )
    throw err
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
}
