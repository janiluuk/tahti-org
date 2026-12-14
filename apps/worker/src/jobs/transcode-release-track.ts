// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { Job } from 'bullmq'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, extname } from 'node:path'
import ffmpeg from 'fluent-ffmpeg'
import { prisma, notifyJobOutcome, Prisma, type JobOutcome } from '@tahti/db'
import { enqueueRightsScan } from '../lib/queue.js'
import { downloadToFile, uploadFile } from '../lib/minio.js'
import { writeThroughToR2 } from '../lib/release-r2-sync.js'
import { fingerprintAndIdentify } from '../lib/track-fingerprint.js'
import { extractWaveformPeaks } from '../lib/waveform.js'
import { rowPeaksOrRetry } from '../lib/row-peaks.js'
import { isFinalAttempt } from '../lib/sound-processing-error.js'

function logLine(fields: Record<string, unknown>, msg: string): void {
  console.log(JSON.stringify({ ...fields, msg, component: 'transcode-release-track' }))
}

function ffprobeMetadata(
  filePath: string,
): Promise<{ duration: number; sampleRate: number; bitDepth: number; format: string }> {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(filePath, (err, metadata) => {
      if (err) return reject(err)
      const stream = metadata.streams.find((s) => s.codec_type === 'audio')
      const fmt = (metadata.format.format_name ?? '').split(',')[0]
      resolve({
        duration: Math.round(metadata.format.duration ?? 0),
        sampleRate: stream?.sample_rate ? parseInt(String(stream.sample_rate), 10) : 44100,
        bitDepth: Number(stream?.bits_per_raw_sample ?? stream?.bits_per_sample ?? 16),
        format: fmt,
      })
    })
  })
}

function transcodeOpus(inputPath: string, outputPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    ffmpeg(inputPath)
      .audioCodec('libopus')
      .audioBitrate('256k')
      .format('ogg')
      .on('error', reject)
      .on('end', () => resolve())
      .save(outputPath)
  })
}

function transcodeFlac(inputPath: string, outputPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    ffmpeg(inputPath)
      .audioCodec('flac')
      .audioFrequency(44100)
      .audioChannels(2)
      // Downsample 24-bit to 16-bit with proper dither
      .outputOptions(['-sample_fmt', 's16', '-af', 'aresample=resampler=soxr:precision=28'])
      .format('flac')
      .on('error', reject)
      .on('end', () => resolve())
      .save(outputPath)
  })
}

/** What the artist is told when a release track can't be processed. */
export function releaseTrackFailedNotice(track: {
  title: string
  releaseId: string
  release: { userId: string }
}): JobOutcome {
  return {
    userId: track.release.userId,
    outcome: 'failed',
    title: `"${track.title}" could not be processed`,
    body: 'Upload the audio for this release track again.',
    fi: {
      title: `Kappaletta "${track.title}" ei voitu käsitellä`,
      body: 'Lataa tämän julkaisukappaleen ääni uudelleen.',
    },
    url: `/studio/releases/${track.releaseId}`,
  }
}

/** What the artist is told when the upload fingerprint matches a recording
 * already in AcoustID — worth checking before the release goes out. */
export function fingerprintMatchNotice(
  track: { title: string; releaseId: string; release: { userId: string } },
  match: { title?: string; artist?: string },
): JobOutcome {
  const known = [match.artist, match.title].filter(Boolean).join(' – ')
  return {
    userId: track.release.userId,
    outcome: 'done',
    title: `"${track.title}" matches a recording already out there`,
    body: known
      ? `AcoustID knows it as ${known}. If that isn't yours, check the rights before you distribute the release.`
      : "If that isn't your own recording, check the rights before you distribute the release.",
    fi: {
      title: `"${track.title}" vastaa jo julkaistua äänitettä`,
      body: known
        ? `AcoustID tuntee sen nimellä ${known}. Jos se ei ole sinun, tarkista oikeudet ennen kuin jakelet julkaisun.`
        : 'Jos se ei ole oma äänitteesi, tarkista oikeudet ennen kuin jakelet julkaisun.',
    },
    url: `/studio/releases/${track.releaseId}`,
  }
}

export async function processTranscodeReleaseTrackJob(job: Job): Promise<void> {
  const { trackId } = job.data as { trackId: string }
  const startedAt = Date.now()

  const track = await prisma.releaseTrack.findUnique({
    where: { id: trackId },
    include: { release: { select: { userId: true } } },
  })

  if (!track) throw new Error(`ReleaseTrack ${trackId} not found`)
  if (!track.sourceKey) throw new Error(`ReleaseTrack ${trackId} has no sourceKey`)

  logLine({ trackId }, `release track ${trackId} transcode starting`)

  const tmpDir = await mkdtemp(join(tmpdir(), 'tahti-rtranscode-'))

  try {
    await prisma.releaseTrack.update({
      where: { id: trackId },
      data: { status: 'SCANNING' },
    })

    const ext = extname(track.sourceKey).slice(1) || 'bin'
    const srcPath = join(tmpDir, `source.${ext}`)
    await downloadToFile(track.sourceKey, srcPath)

    const meta = await ffprobeMetadata(srcPath)

    if (meta.duration < 1) throw new Error('Audio too short (< 1 second)')
    if (meta.duration > 8 * 3600) throw new Error('Audio too long (> 8 hours)')

    let peaks = await extractWaveformPeaks(srcPath)

    await prisma.releaseTrack.update({
      where: { id: trackId },
      data: {
        status: 'TRANSCODING',
        durationSec: meta.duration,
        sourceSampleRate: meta.sampleRate,
        sourceBitDepth: meta.bitDepth,
        sourceFormat: meta.format,
      },
    })

    const base = `releases/${track.release.userId}/${track.releaseId}/${trackId}`
    const opusPath = join(tmpDir, 'stream.ogg')
    const streamKey = `${base}/stream.ogg`

    await transcodeOpus(srcPath, opusPath)
    peaks = await rowPeaksOrRetry(peaks, opusPath)
    await uploadFile(streamKey, opusPath, 'audio/ogg')

    let flacKey: string | undefined
    // Produce FLAC derivative when source is lossless (wav/flac/aiff) or high-res
    const losslessFormats = ['wav', 'flac', 'aiff', 'pcm_s16le', 'pcm_s24le', 'pcm_s32le']
    if (losslessFormats.some((f) => meta.format.includes(f)) || meta.bitDepth >= 16) {
      const flacPath = join(tmpDir, 'download.flac')
      flacKey = `${base}/download.flac`
      await transcodeFlac(srcPath, flacPath)
      await uploadFile(flacKey, flacPath, 'audio/flac')
    }

    // Long-term lossless mirror — the original upload, bit-for-bit, not the
    // (possibly re-encoded) FLAC derivative above.
    const r2 = await writeThroughToR2(
      srcPath,
      `${base}/original.${ext}`,
      `audio/${ext}`,
      track.release.userId,
    )

    const { fingerprint, match } = await fingerprintAndIdentify(
      srcPath,
      meta.duration,
      track.release.userId,
    )

    await prisma.releaseTrack.update({
      where: { id: trackId },
      data: {
        streamKey,
        flacKey: flacKey ?? null,
        r2Key: r2?.r2Key ?? null,
        r2SizeBytes: r2?.sizeBytes ?? null,
        // New audio: a failed extraction must not leave the previous audio's waveform.
        peaks: peaks ?? Prisma.DbNull,
        fingerprint,
        fingerprintMatch: match ?? Prisma.JsonNull,
        status: 'READY',
      },
    })
    if (match) await notifyJobOutcome(prisma, fingerprintMatchNotice(track, match))
    await enqueueRightsScan('RELEASE_TRACK', trackId)
    logLine(
      { trackId, hasFlac: Boolean(flacKey), elapsedMs: Date.now() - startedAt },
      `release track ${trackId} transcode done in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
    )
  } catch (err) {
    await prisma.releaseTrack.update({
      where: { id: trackId },
      data: { status: 'FAILED' },
    })
    if (isFinalAttempt(job)) await notifyJobOutcome(prisma, releaseTrackFailedNotice(track))
    logLine(
      {
        trackId,
        elapsedMs: Date.now() - startedAt,
        error: err instanceof Error ? err.message : String(err),
      },
      `release track ${trackId} transcode failed after ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
    )
    throw err
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
}
