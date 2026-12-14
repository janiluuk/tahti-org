// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { UnrecoverableError, type Job } from 'bullmq'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ffmpeg from 'fluent-ffmpeg'
import { prisma, ensureInitialVersion, notifyJobOutcome, Prisma, type JobOutcome } from '@tahti/db'
import {
  chooseLossyOutputBitrateKbps,
  deriveQualityBadge,
  isLosslessCodec,
  isRightsGatedContent,
  isLosslessSource,
  mergeDetectedSoundMetadata,
  mergeParsedSoundTags,
  parseSoundFileTags,
  sourceFormatLabel,
} from '@tahti/shared'
import { downloadSourceCached } from '../lib/source-cache.js'
import { DeadlineExceededError, withDeadline } from '../lib/deadline.js'
import { uploadFile } from '../lib/minio.js'
import {
  enqueueBackfillEditorPeaks,
  enqueueEncodeStreamingCopy,
  enqueueRightsScan,
  enqueueWarmSoundFallbackCache,
} from '../lib/queue.js'
import { announceNewPublicTrack, isFirstTranscode } from '../lib/new-track-announcement.js'
import { analyzeAudioAcoustics, prepareAnalysisWav } from '../lib/audio-analysis.js'
import { extractWaveformPeaks } from '../lib/waveform.js'
import { rowPeaksOrRetry } from '../lib/row-peaks.js'
import {
  extractAndStoreFinePeaks,
  extractEditorPeaksPyramid,
  finePeaksKey,
} from '../lib/editor-peaks.js'
import { FINE_PEAKS_MIN_DURATION_SEC, type PeaksPyramid } from '@tahti/audio-edit'
import {
  isFinalAttempt,
  soundProcessingErrorMessage,
  soundProcessingErrorMessageFi,
  type SoundProcessingStage,
} from '../lib/sound-processing-error.js'

const DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1000
const STORE_TIMEOUT_MS = 15 * 60 * 1000

/** Peaks columns for newly transcoded audio. A failed extraction clears the
 * column rather than keeping the previous audio's peaks, so the daily sweep
 * refills it, and the sweep's failure count starts over for the new audio. */
export function freshPeaksData(peaks: number[] | null, editorPeaks: PeaksPyramid | null) {
  return {
    peaks: peaks ?? Prisma.DbNull,
    editorPeaks: editorPeaks
      ? (editorPeaks as unknown as Prisma.InputJsonValue)
      : (Prisma.DbNull as Prisma.NullableJsonNullValueInput),
    editorPeaksFailures: 0,
  }
}

/** fluent-ffmpeg's errors for a process ended by a signal, e.g. the ffmpeg watchdog. */
export function isKilledFfmpeg(err: unknown): boolean {
  return (
    err instanceof Error &&
    /ffmpeg was killed with signal|ffprobe exited with code null/i.test(err.message)
  )
}

function logLine(fields: Record<string, unknown>, msg: string): void {
  console.log(JSON.stringify({ ...fields, msg, component: 'transcode' }))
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

/** Read embedded ID3/Vorbis tags from format + audio stream. */
export function ffprobeEmbeddedTags(filePath: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(filePath, (err, metadata) => {
      if (err) return reject(err)
      const stream = metadata.streams.find((s) => s.codec_type === 'audio')
      resolve({
        ...(metadata.format.tags ?? {}),
        ...(stream?.tags ?? {}),
      })
    })
  })
}

async function buildTagPatch(
  item: {
    description: string | null
    genre: string | null
    genreCustom: string | null
    recordingLocation: string | null
    mixVersion: string | null
    useDetectedBpmKey: boolean
  },
  embeddedTags: Record<string, unknown>,
  rawPath: string,
  tmpDir: string,
  durationSec: number,
): Promise<Record<string, unknown>> {
  const embedded = parseSoundFileTags(embeddedTags)
  let merged = embedded

  if (item.useDetectedBpmKey && (embedded.bpm == null || embedded.key == null)) {
    const analysisWav = join(tmpDir, 'analysis.wav')
    await prepareAnalysisWav(rawPath, analysisWav, durationSec)
    const acoustic = await analyzeAudioAcoustics(analysisWav, {
      needBpm: embedded.bpm == null,
      needKey: embedded.key == null,
    })
    merged = mergeParsedSoundTags(embedded, acoustic)
  }

  const patch: Record<string, unknown> = {
    ...mergeDetectedSoundMetadata(item, merged),
  }
  if (merged.bpm != null) patch.bpmDetected = merged.bpm
  if (merged.key != null) patch.keyDetected = merged.key
  return patch
}

/** What the artist is told when a new upload has finished processing. */
export function uploadReadyNotice(item: {
  id: string
  title: string
  isPublic: boolean
  channel: { userId: string }
}): JobOutcome {
  return {
    userId: item.channel.userId,
    outcome: 'done',
    title: `"${item.title}" is ready`,
    body: item.isPublic
      ? 'It is live on your channel.'
      : 'It is saved as private; publish it from Studio when you are ready.',
    fi: {
      title: `"${item.title}" on valmis`,
      body: item.isPublic
        ? 'Se on julkaistu kanavallasi.'
        : 'Se on tallennettu yksityisenä; julkaise se Studiossa, kun olet valmis.',
    },
    url: `/studio/sounds/${item.id}`,
  }
}

/**
 * Whether this transcode holds the track back for the copyright check. A new
 * track (or one already held) stays PROCESSING until `rights-scan` releases
 * it; sets are scanned for the record but released at once. A held track is
 * never re-scanned by a re-transcode: only the board clears it.
 */
export function rightsGate(
  item: { contentType: string; rightsState: string },
  durationSec: number,
  firstTranscode: boolean,
  heldForRights: boolean,
): { gated: boolean; scan: boolean; rightsState?: 'CHECKING' } {
  if (item.rightsState === 'HELD') return { gated: true, scan: false }
  if (!firstTranscode && !heldForRights) return { gated: false, scan: false }
  if (!isRightsGatedContent(item.contentType, durationSec)) return { gated: false, scan: true }
  return { gated: true, scan: true, rightsState: 'CHECKING' }
}

export async function processTranscodeJob(job: Job): Promise<void> {
  const { itemId } = job.data as { itemId: string }
  const startedAt = Date.now()

  const item = await prisma.sound.findUnique({
    where: { id: itemId },
    include: { channel: { select: { slug: true, userId: true } } },
  })

  if (!item) throw new Error(`Sound ${itemId} not found`)
  if (!item.rawKey) throw new Error(`Sound ${itemId} has no rawKey (embed-only source?)`)

  await prisma.sound.update({
    where: { id: itemId },
    data: { status: 'PROCESSING', processingError: null },
  })

  logLine({ itemId }, `sound item ${itemId} transcode starting`)
  const firstTranscode = await isFirstTranscode(prisma, itemId, item.status)
  const heldForRights = item.rightsState === 'CHECKING' || item.rightsState === 'HELD'

  const tmpDir = await mkdtemp(join(tmpdir(), 'tahti-transcode-'))
  let stage: SoundProcessingStage | null = 'download'

  try {
    const rawPath = join(tmpDir, 'raw_input')
    await withDeadline(downloadSourceCached(item.rawKey, rawPath), DOWNLOAD_TIMEOUT_MS, 'download')

    stage = 'probe'
    const sourceMeta = await ffprobeFormat(rawPath)
    stage = 'encode'
    const embeddedTags = await ffprobeEmbeddedTags(rawPath).catch(() => ({}))
    const tagPatch = await buildTagPatch(item, embeddedTags, rawPath, tmpDir, sourceMeta.duration)
    const lossless = isLosslessSource(sourceMeta.format) || isLosslessCodec(sourceMeta.codec)
    let peaks = await extractWaveformPeaks(rawPath)
    const editorPeaks = await extractEditorPeaksPyramid(rawPath, sourceMeta.duration)
    if (editorPeaks && sourceMeta.duration >= FINE_PEAKS_MIN_DURATION_SEC) {
      const fine = await extractAndStoreFinePeaks(
        rawPath,
        sourceMeta.channels,
        finePeaksKey(item.channel.slug, itemId),
      )
      if (fine) editorPeaks.fine = fine
    }
    const sourceFormat = sourceFormatLabel(sourceMeta.codec)

    if (lossless) {
      const flacPath = join(tmpDir, 'output.flac')
      await ffmpegToFlac(rawPath, flacPath)
      peaks = await rowPeaksOrRetry(peaks, flacPath)
      const flacKey = `flac/${item.channel.slug}/${itemId}.flac`
      stage = 'store'
      await withDeadline(uploadFile(flacKey, flacPath, 'audio/flac'), STORE_TIMEOUT_MS, 'store')
      stage = null

      const gate = rightsGate(item, sourceMeta.duration, firstTranscode, heldForRights)
      await prisma.sound.update({
        where: { id: itemId },
        data: {
          status: gate.gated ? 'PROCESSING' : 'READY',
          ...(gate.rightsState ? { rightsState: gate.rightsState } : {}),
          processingError: null,
          unplayableAt: null,
          flacKey,
          mp3Key: null,
          // A lossless upload is playable now, off the FLAC — the
          // compressed streaming copy for low-bandwidth/non-FLAC clients
          // runs as a separate background job right after so it doesn't
          // hold up this one going READY.
          streamingCopyStatus: 'PENDING',
          durationSec: sourceMeta.duration,
          ...freshPeaksData(peaks, editorPeaks),
          sourceFormat,
          sourceBitrateKbps: null,
          sourceSampleRateHz: sourceMeta.sampleRateHz,
          sourceBitDepth: sourceMeta.bitDepth,
          sourceChannels: sourceMeta.channels,
          qualityBadge: deriveQualityBadge(item.source, true),
          ...tagPatch,
        },
      })
      await ensureInitialVersion(prisma, itemId)
      if (firstTranscode && !gate.gated) {
        await announceNewPublicTrack(prisma, itemId)
        await notifyJobOutcome(prisma, uploadReadyNotice(item))
      }
      if (gate.scan) await enqueueRightsScan('SOUND', itemId)
      await enqueueWarmSoundFallbackCache(item.channelId)
      await enqueueEncodeStreamingCopy(itemId)
      if (!peaks || !editorPeaks) {
        await enqueueBackfillEditorPeaks(itemId)
      }
      logLine(
        { itemId, targetFormat: 'flac', elapsedMs: Date.now() - startedAt },
        `sound item ${itemId} transcode to flac done in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
      )
      return
    }

    // Lossy source: never re-encode at a higher bitrate than the source (no
    // upscaling) and never drop below it either (no needless quality loss).
    const outputBitrateKbps = chooseLossyOutputBitrateKbps(sourceMeta.bitrateKbps)
    const mp3Path = join(tmpDir, 'output.mp3')
    await ffmpegToMp3(rawPath, mp3Path, outputBitrateKbps)
    peaks = await rowPeaksOrRetry(peaks, mp3Path)
    const mp3Key = `mp3/${item.channel.slug}/${itemId}.mp3`
    stage = 'store'
    await withDeadline(uploadFile(mp3Key, mp3Path, 'audio/mpeg'), STORE_TIMEOUT_MS, 'store')
    stage = null

    const gate = rightsGate(item, sourceMeta.duration, firstTranscode, heldForRights)
    await prisma.sound.update({
      where: { id: itemId },
      data: {
        status: gate.gated ? 'PROCESSING' : 'READY',
        ...(gate.rightsState ? { rightsState: gate.rightsState } : {}),
        processingError: null,
        unplayableAt: null,
        mp3Key,
        durationSec: sourceMeta.duration,
        ...freshPeaksData(peaks, editorPeaks),
        sourceFormat,
        sourceBitrateKbps: sourceMeta.bitrateKbps,
        sourceSampleRateHz: sourceMeta.sampleRateHz,
        sourceBitDepth: sourceMeta.bitDepth,
        sourceChannels: sourceMeta.channels,
        qualityBadge: deriveQualityBadge(item.source, false),
        ...tagPatch,
      },
    })

    await ensureInitialVersion(prisma, itemId)
    if (firstTranscode && !gate.gated) {
      await announceNewPublicTrack(prisma, itemId)
      await notifyJobOutcome(prisma, uploadReadyNotice(item))
    }
    if (gate.scan) await enqueueRightsScan('SOUND', itemId)
    await enqueueWarmSoundFallbackCache(item.channelId)
    if (!peaks || !editorPeaks) {
      await enqueueBackfillEditorPeaks(itemId)
    }
    logLine(
      { itemId, targetFormat: 'mp3', elapsedMs: Date.now() - startedAt },
      `sound item ${itemId} transcode to mp3 done in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
    )
  } catch (err) {
    // Until BullMQ runs out of attempts the sound stays in the processing
    // list, so the owner is not told it failed and then see it succeed. A
    // killed (hung) ffmpeg is final at once: retrying would jam the lane again.
    const killed = isKilledFfmpeg(err)
    const final = killed || isFinalAttempt(job)
    await prisma.sound.update({
      where: { id: itemId },
      data: final
        ? { status: 'ERROR', processingError: soundProcessingErrorMessage(stage) }
        : { status: 'PENDING' },
    })
    if (final) {
      await notifyJobOutcome(prisma, {
        userId: item.channel.userId,
        outcome: 'failed',
        title: `"${item.title}" could not be processed`,
        body: soundProcessingErrorMessage(stage),
        fi: {
          title: `Kappaletta "${item.title}" ei voitu käsitellä`,
          body: soundProcessingErrorMessageFi(stage),
        },
        url: `/studio/sounds/${itemId}`,
      })
    }
    logLine(
      {
        itemId,
        stage,
        finalAttempt: final,
        timedOut: err instanceof DeadlineExceededError,
        killedFfmpeg: killed,
        elapsedMs: Date.now() - startedAt,
        error: err instanceof Error ? err.message : String(err),
      },
      `sound item ${itemId} transcode failed after ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
    )
    if (killed) throw new UnrecoverableError(err instanceof Error ? err.message : String(err))
    throw err
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
}
