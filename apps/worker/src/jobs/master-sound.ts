// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { Job } from 'bullmq'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { notifyJobOutcome, prisma, type JobOutcome } from '@tahti/db'
import { deleteObject, downloadToFile, uploadFile } from '../lib/minio.js'
import { isFinalAttempt } from '../lib/sound-processing-error.js'
import { downloadSourceCached } from '../lib/source-cache.js'
import { extractWaveformPeaks } from '../lib/waveform.js'

const MASTERING_URL = (process.env.MASTERING_URL ?? 'http://localhost:8091').replace(/\/$/, '')

export interface MasterSoundPayload {
  masteringJobId: string
  soundId: string
  channelSlug: string
  sourceKey: string
  referenceKey: string
}

/** How long an unsaved mastered preview is kept. */
export const MASTERING_PREVIEW_DAYS = 7

export interface MasterSoundDeps {
  master?: (
    target: { path: string; name: string },
    reference: { path: string; name: string },
  ) => Promise<Buffer>
  download?: (key: string, path: string) => Promise<void>
  upload?: (key: string, path: string, contentType: string) => Promise<void>
  removeReference?: (key: string) => Promise<void>
  peaks?: (path: string) => Promise<number[] | null>
}

/** Sends the track and its reference to the mastering service (Matchering)
 * and returns the mastered track as 24-bit WAV. */
export async function masterWithService(
  target: { path: string; name: string },
  reference: { path: string; name: string },
): Promise<Buffer> {
  const form = new FormData()
  form.append('target', new Blob([await readFile(target.path)]), target.name)
  form.append('reference', new Blob([await readFile(reference.path)]), reference.name)
  const response = await fetch(`${MASTERING_URL}/master`, { method: 'POST', body: form })
  if (!response.ok) {
    const body = await response.text().catch(() => '')
    let detail = body
    try {
      const parsed = JSON.parse(body) as { detail?: unknown }
      if (typeof parsed.detail === 'string') detail = parsed.detail
    } catch {
      detail = body
    }
    throw new Error(`Mastering failed (${response.status}): ${detail.slice(0, 300)}`)
  }
  return Buffer.from(await response.arrayBuffer())
}

export function masteringOutcomeNotice(
  sound: { id: string; title: string; channel: { userId: string } },
  outcome: 'done' | 'failed',
): JobOutcome {
  return outcome === 'done'
    ? {
        userId: sound.channel.userId,
        outcome,
        title: `"${sound.title}" is mastered`,
        body: `Compare it with the original and save it as a new version within ${MASTERING_PREVIEW_DAYS} days.`,
        fi: {
          title: `Kappale "${sound.title}" on masteroitu`,
          body: `Vertaa sitä alkuperäiseen ja tallenna se uudeksi versioksi ${MASTERING_PREVIEW_DAYS} päivän kuluessa.`,
        },
        url: `/studio/sounds/${sound.id}/mastering`,
      }
    : {
        userId: sound.channel.userId,
        outcome,
        title: `"${sound.title}" could not be mastered`,
        body: 'The track is unchanged. Try again, or with another reference track.',
        fi: {
          title: `Kappaletta "${sound.title}" ei voitu masteroida`,
          body: 'Kappale on ennallaan. Yritä uudelleen tai toisella referenssikappaleella.',
        },
        url: `/studio/sounds/${sound.id}/mastering`,
      }
}

async function tellOwner(soundId: string, outcome: 'done' | 'failed'): Promise<void> {
  const sound = await prisma.sound.findUnique({
    where: { id: soundId },
    select: { id: true, title: true, channel: { select: { userId: true } } },
  })
  if (sound) await notifyJobOutcome(prisma, masteringOutcomeNotice(sound, outcome))
}

/** Masters a track to a reference track into a preview the artist compares
 * with the original; saving it as a version is their call (see the API's
 * mastering save route). The uploaded reference is deleted once used. */
export async function processMasterSoundJob(job: Job, deps: MasterSoundDeps = {}): Promise<void> {
  const { masteringJobId, soundId, channelSlug, sourceKey, referenceKey } =
    job.data as MasterSoundPayload
  const master = deps.master ?? masterWithService
  const upload = deps.upload ?? uploadFile
  const removeReference = deps.removeReference ?? deleteObject

  const row = await prisma.soundMasteringJob.findUnique({ where: { id: masteringJobId } })
  if (!row) throw new Error(`SoundMasteringJob ${masteringJobId} not found`)
  await prisma.soundMasteringJob.update({
    where: { id: masteringJobId },
    data: { status: 'PROCESSING', errorMessage: null },
  })

  const tmpDir = await mkdtemp(join(tmpdir(), 'tahti-master-'))
  const outputKey = `raw/${channelSlug}/mastered-${masteringJobId}.wav`
  try {
    await job.updateProgress?.({ pct: 0.05, phase: 'download' })
    const target = { path: join(tmpDir, 'target'), name: `target${extname(sourceKey) || '.audio'}` }
    const reference = {
      path: join(tmpDir, 'reference'),
      name: `reference${extname(referenceKey) || '.audio'}`,
    }
    if (deps.download) {
      await deps.download(sourceKey, target.path)
      await deps.download(referenceKey, reference.path)
    } else {
      await downloadSourceCached(sourceKey, target.path)
      await downloadToFile(referenceKey, reference.path)
    }

    await job.updateProgress?.({ pct: 0.2, phase: 'mastering' })
    const mastered = await master(target, reference)
    const outputPath = join(tmpDir, 'mastered.wav')
    await writeFile(outputPath, mastered)
    const peaks = await (deps.peaks ?? extractWaveformPeaks)(outputPath).catch(() => null)

    await job.updateProgress?.({ pct: 0.9, phase: 'upload' })
    await upload(outputKey, outputPath, 'audio/wav')
    await prisma.soundMasteringJob.update({
      where: { id: masteringJobId },
      data: {
        status: 'READY',
        outputKey,
        ...(peaks?.length ? { peaks } : {}),
        expiresAt: new Date(Date.now() + MASTERING_PREVIEW_DAYS * 24 * 60 * 60 * 1000),
      },
    })
    await removeReference(referenceKey).catch(() => {})
    await job.updateProgress?.({ pct: 1, phase: 'done' })
    await tellOwner(soundId, 'done')
  } catch (err) {
    await prisma.soundMasteringJob.update({
      where: { id: masteringJobId },
      data: {
        status: 'ERROR',
        errorMessage: (err instanceof Error ? err.message : String(err)).slice(0, 500),
      },
    })
    if (job.opts && isFinalAttempt(job)) {
      await removeReference(referenceKey).catch(() => {})
      await tellOwner(soundId, 'failed')
    }
    throw err
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
}

/** Deletes mastered previews nobody saved once they expire. */
export async function processMasteringPreviewRetentionJob(
  now: Date = new Date(),
  remove: (key: string) => Promise<void> = deleteObject,
): Promise<{ removed: number }> {
  const expired = await prisma.soundMasteringJob.findMany({
    where: { versionId: null, expiresAt: { lt: now } },
    select: { id: true, outputKey: true },
    take: 500,
  })
  for (const row of expired) {
    if (row.outputKey) await remove(row.outputKey).catch(() => {})
  }
  if (expired.length) {
    await prisma.soundMasteringJob.deleteMany({
      where: { id: { in: expired.map((row) => row.id) } },
    })
  }
  return { removed: expired.length }
}
