// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { Job } from 'bullmq'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { notifyJobOutcome, prisma, Prisma } from '@tahti/db'
import {
  rightsDecision,
  rightsHeldCopy,
  rightsSignalsFromTags,
  type AcoustidFullMatch,
} from '@tahti/shared'
import { downloadSourceCached } from '../lib/source-cache.js'
import { fingerprintAndIdentify } from '../lib/track-fingerprint.js'
import { identifyWithAcrcloud } from '../lib/rights-acrcloud.js'
import { announceNewPublicTrack } from '../lib/new-track-announcement.js'
import { isFinalAttempt } from '../lib/sound-processing-error.js'
import type { RightsScanSubject } from '../lib/queue.js'
import { ffprobeEmbeddedTags, uploadReadyNotice } from './transcode.js'

type RightsSubject = {
  subjectType: RightsScanSubject
  subjectId: string
  soundId: string | null
  ownerUserId: string
  title: string
  contentType: string | null
  rawKey: string
  durationSec: number
}

async function loadSubject(
  subjectType: RightsScanSubject,
  subjectId: string,
): Promise<RightsSubject | null> {
  if (subjectType === 'SOUND') {
    const sound = await prisma.sound.findUnique({
      where: { id: subjectId },
      select: {
        id: true,
        title: true,
        contentType: true,
        rawKey: true,
        durationSec: true,
        channel: { select: { userId: true } },
      },
    })
    if (!sound?.rawKey) return null
    return {
      subjectType,
      subjectId,
      soundId: sound.id,
      ownerUserId: sound.channel.userId,
      title: sound.title,
      contentType: sound.contentType,
      rawKey: sound.rawKey,
      durationSec: sound.durationSec ?? 0,
    }
  }
  if (subjectType === 'SOUND_VERSION') {
    const version = await prisma.soundVersion.findUnique({
      where: { id: subjectId },
      select: {
        rawKey: true,
        durationSec: true,
        sound: {
          select: {
            id: true,
            title: true,
            contentType: true,
            channel: { select: { userId: true } },
          },
        },
      },
    })
    if (!version) return null
    return {
      subjectType,
      subjectId,
      soundId: version.sound.id,
      ownerUserId: version.sound.channel.userId,
      title: version.sound.title,
      contentType: version.sound.contentType,
      rawKey: version.rawKey,
      durationSec: version.durationSec ?? 0,
    }
  }
  const track = await prisma.releaseTrack.findUnique({
    where: { id: subjectId },
    select: {
      title: true,
      sourceKey: true,
      durationSec: true,
      release: { select: { userId: true } },
    },
  })
  if (!track?.sourceKey) return null
  return {
    subjectType,
    subjectId,
    soundId: null,
    ownerUserId: track.release.userId,
    title: track.title,
    contentType: 'TRACK',
    rawKey: track.sourceKey,
    durationSec: track.durationSec ?? 0,
  }
}

function bestMatch(
  acoustid: AcoustidFullMatch | null,
  acr: { title: string; artist?: string; score: number } | null | undefined,
): AcoustidFullMatch | null {
  const fromAcr: AcoustidFullMatch | null = acr
    ? {
        acoustidId: 'acrcloud',
        score: acr.score > 1 ? acr.score / 100 : acr.score,
        title: acr.title,
        ...(acr.artist ? { artist: acr.artist } : {}),
      }
    : null
  if (!acoustid) return fromAcr
  if (!fromAcr) return acoustid
  return fromAcr.score > acoustid.score ? fromAcr : acoustid
}

/** Puts a held-for-checking track live: READY, plus the announcement and notice it skipped. */
export async function releaseCheckedSound(soundId: string, rightsState: 'CLEAR' | 'CLEARED') {
  const released = await prisma.sound.updateMany({
    where: { id: soundId, rightsState: { in: ['CHECKING', 'HELD'] } },
    data: { status: 'READY', rightsState },
  })
  if (released.count === 0) return
  const sound = await prisma.sound.findUnique({
    where: { id: soundId },
    select: { id: true, title: true, isPublic: true, channel: { select: { userId: true } } },
  })
  if (!sound) return
  await announceNewPublicTrack(prisma, soundId)
  await notifyJobOutcome(prisma, uploadReadyNotice(sound))
}

async function tellHeld(subject: RightsSubject, match: AcoustidFullMatch | null) {
  const input = {
    title: subject.title,
    ...(match?.artist ? { matchArtist: match.artist } : {}),
    ...(match?.title ? { matchTitle: match.title } : {}),
  }
  const en = rightsHeldCopy('en', input)
  await notifyJobOutcome(prisma, {
    userId: subject.ownerUserId,
    outcome: 'failed',
    title: en.title,
    body: en.body,
    fi: rightsHeldCopy('fi', input),
    url: subject.soundId ? `/studio/sounds/${subject.soundId}` : '/studio/releases',
  })
}

async function applyGate(
  subject: RightsSubject,
  decision: { outcome: string; blocking: boolean },
  match: AcoustidFullMatch | null,
) {
  if (decision.outcome === 'ERROR') return
  if (subject.subjectType === 'SOUND' && subject.soundId) {
    const sound = await prisma.sound.findUnique({
      where: { id: subject.soundId },
      select: { rightsState: true },
    })
    if (sound?.rightsState !== 'CHECKING') return
    if (decision.blocking) {
      await prisma.sound.update({ where: { id: subject.soundId }, data: { rightsState: 'HELD' } })
      await tellHeld(subject, match)
      return
    }
    await releaseCheckedSound(subject.soundId, 'CLEAR')
    return
  }
  if (subject.subjectType === 'SOUND_VERSION' && decision.blocking) {
    await tellHeld(subject, match)
  }
}

/**
 * Copyright screening for new audio (docs/todo copyright-upload-screening).
 * Fingerprints the file (AcoustID, plus ACRCloud samples when configured),
 * reads store and label clues from its tags, records a RightsCheck, and
 * releases or holds a track the transcode left in CHECKING. A failed lookup
 * keeps the track held; the ten-minute sweep scans it again.
 */
export async function processRightsScanJob(job: Job): Promise<void> {
  const { subjectType, subjectId, release } = job.data as {
    subjectType: RightsScanSubject
    subjectId: string
    release?: boolean
  }
  if (release && subjectType === 'SOUND') {
    await releaseCheckedSound(subjectId, 'CLEARED')
    return
  }
  if (release && subjectType === 'SOUND_VERSION') return
  const subject = await loadSubject(subjectType, subjectId)
  if (!subject) return

  const tmpDir = await mkdtemp(join(tmpdir(), 'tahti-rights-'))
  try {
    const path = join(tmpDir, 'source')
    await downloadSourceCached(subject.rawKey, path)
    const tags = await ffprobeEmbeddedTags(path).catch(() => ({}))
    const signals = rightsSignalsFromTags(tags)
    const acoustid = await fingerprintAndIdentify(
      path,
      subject.durationSec,
      subject.ownerUserId,
      true,
    )
    const acr = await identifyWithAcrcloud(path, subject.durationSec, tmpDir)
    const match = bestMatch(acoustid.match, acr)
    const decision = rightsDecision({
      checked: acoustid.checked || acr !== undefined,
      fingerprinted: Boolean(acoustid.fingerprint),
      match,
      signals,
    })
    if (decision.outcome === 'ERROR' && !isFinalAttempt(job)) {
      throw new Error(
        `rights scan for ${subjectType} ${subjectId} could not fingerprint or look up`,
      )
    }
    await prisma.rightsCheck.create({
      data: {
        subjectType,
        subjectId,
        soundId: subject.soundId,
        ownerUserId: subject.ownerUserId,
        title: subject.title.slice(0, 300),
        contentType: subject.contentType,
        provider: acr === undefined ? 'acoustid' : 'acoustid+acrcloud',
        outcome: decision.outcome,
        blocking: decision.blocking,
        topScore: match?.score ?? null,
        matches: match ? (match as Prisma.InputJsonValue) : Prisma.JsonNull,
        signals: signals as Prisma.InputJsonValue,
        fingerprint: acoustid.fingerprint,
        durationSec: Math.round(subject.durationSec) || null,
      },
    })
    await applyGate(subject, decision, match)
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
}
