// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { Job } from 'bullmq'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, extname } from 'node:path'
import { prisma, getUserIntegrationCredential, notifyJobOutcome } from '@tahti/db'
import { isFinalAttempt } from '../lib/sound-processing-error.js'
import { downloadToFile } from '../lib/minio.js'
import { uploadTrackToHearthis, HearthisPremiumRequiredError } from '@tahti/hearthis'

export async function processHearthisExportJob(job: Job): Promise<void> {
  const { soundId } = job.data as { soundId: string }

  const item = await prisma.sound.findUnique({
    where: { id: soundId },
    select: {
      id: true,
      title: true,
      rawKey: true,
      flacKey: true,
      mp3Key: true,
      channel: { select: { userId: true } },
    },
  })
  if (!item) throw new Error(`Sound ${soundId} not found`)

  const sourceKey = item.rawKey ?? item.flacKey ?? item.mp3Key
  if (!sourceKey) throw new Error(`Sound ${soundId} has no audio file to export`)

  const credential = await getUserIntegrationCredential(
    prisma,
    item.channel.userId,
    'hearthis-export',
  )
  if (!credential?.key || !credential.secret) {
    await prisma.sound.update({
      where: { id: soundId },
      data: { hearthisExportStatus: 'failed' },
    })
    throw new Error(`Sound ${soundId}: hearthis-export credential not installed`)
  }

  const tmpDir = await mkdtemp(join(tmpdir(), 'tahti-hearthis-export-'))
  try {
    const ext = extname(sourceKey).slice(1) || 'mp3'
    const srcPath = join(tmpDir, `source.${ext}`)
    await downloadToFile(sourceKey, srcPath)
    const audioBuffer = await readFile(srcPath)

    const result = await uploadTrackToHearthis(
      { key: credential.key, secret: credential.secret },
      { title: item.title, audioBuffer, filename: `${item.id}.${ext}` },
    )

    await prisma.sound.update({
      where: { id: soundId },
      data: {
        hearthisExportId: result.remoteId,
        hearthisExportStatus: 'delivered',
        hearthisExportedAt: new Date(),
      },
    })
    await notifyJobOutcome(prisma, {
      userId: item.channel.userId,
      outcome: 'done',
      title: `"${item.title}" is on hearthis.at`,
      fi: { title: `"${item.title}" on nyt hearthis.at-palvelussa` },
      url: `/studio/sounds/${soundId}`,
    })
  } catch (err) {
    await prisma.sound.update({
      where: { id: soundId },
      data: { hearthisExportStatus: 'failed' },
    })
    if (job.opts && isFinalAttempt(job)) {
      await notifyJobOutcome(prisma, {
        userId: item.channel.userId,
        outcome: 'failed',
        title: `"${item.title}" could not be sent to hearthis.at`,
        body:
          err instanceof HearthisPremiumRequiredError
            ? 'hearthis.at needs a Premium account for uploads; check yours, then try again.'
            : 'Open the track in Studio and try again.',
        fi: {
          title: `Kappaletta "${item.title}" ei voitu lähettää hearthis.at-palveluun`,
          body:
            err instanceof HearthisPremiumRequiredError
              ? 'hearthis.at vaatii latauksiin Premium-tilin; tarkista omasi ja yritä uudelleen.'
              : 'Avaa kappale Studiossa ja yritä uudelleen.',
        },
        url: `/studio/sounds/${soundId}`,
      })
    }
    // Surfaced in job logs, not persisted (Sound has no error-message
    // column — same convention as Release.revelatorStatus) — but distinguish
    // the Premium-lapsed case in the message so ops can tell it apart from a
    // transient/network failure at a glance.
    if (err instanceof HearthisPremiumRequiredError) {
      throw new Error(
        `Sound ${soundId}: hearthis.at Premium is required (account may have lapsed) — ${err.message}`,
      )
    }
    throw err
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
}
