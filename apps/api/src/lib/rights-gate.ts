// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { isRightsGatedContent, RIGHTS_GATE_SINCE } from '@tahti/shared'

type LatestCheck = { outcome: string; blocking: boolean; clearedAt: Date | null }

async function latestChecks(
  prisma: PrismaClient,
  subjectType: 'SOUND_VERSION' | 'RELEASE_TRACK',
  subjectIds: string[],
): Promise<Map<string, LatestCheck>> {
  if (subjectIds.length === 0) return new Map()
  const rows = await prisma.rightsCheck.findMany({
    where: { subjectType, subjectId: { in: subjectIds } },
    orderBy: { createdAt: 'desc' },
    select: { subjectId: true, outcome: true, blocking: true, clearedAt: true },
  })
  const latest = new Map<string, LatestCheck>()
  for (const row of rows) if (!latest.has(row.subjectId)) latest.set(row.subjectId, row)
  return latest
}

function isHeld(check: LatestCheck | undefined): boolean {
  return Boolean(check?.blocking && !check.clearedAt)
}

/** Titles of a release's tracks the copyright check is holding. */
export async function heldReleaseTrackTitles(
  prisma: PrismaClient,
  releaseId: string,
): Promise<string[]> {
  const tracks = await prisma.releaseTrack.findMany({
    where: { releaseId },
    select: { id: true, title: true },
  })
  const latest = await latestChecks(
    prisma,
    'RELEASE_TRACK',
    tracks.map((track) => track.id),
  )
  return tracks.filter((track) => isHeld(latest.get(track.id))).map((track) => track.title)
}

/** Why a sound version can't go live yet, or null when it can. */
export async function versionRightsBlock(
  prisma: PrismaClient,
  version: { id: string; createdAt: Date; durationSec: number | null },
  contentType: string,
): Promise<'checking' | 'held' | null> {
  if (!isRightsGatedContent(contentType, version.durationSec)) return null
  const check = (await latestChecks(prisma, 'SOUND_VERSION', [version.id])).get(version.id)
  if (!check) return version.createdAt < RIGHTS_GATE_SINCE ? null : 'checking'
  if (check.outcome === 'ERROR') return 'checking'
  return isHeld(check) ? 'held' : null
}
