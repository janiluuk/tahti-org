// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { splitAlbumTrackTitle } from '@tahti/shared'
import { planAlbumTrackTitles, type AlbumTrackTitleBackup } from './album-track-titles.js'

export interface StrayTitleRow {
  soundId: string
  oldTitle: string
  newTitle: string
  albumName: string
  trackNumber: number
  /** Why `planAlbumTrackTitles` left the sound alone. */
  reason: string
  /** Another sound of the artist already has the cleaned title. */
  duplicateOfSoundId: string | null
}

export interface StrayTitlePlan {
  username: string
  rows: StrayTitleRow[]
}

/**
 * The titles `planAlbumTrackTitles` lists as "left unchanged": uploads still
 * named "Artist - Album - NN - Title" that sit outside their album (a second
 * upload, or one that is not READY). Only the title is cleaned; collections,
 * positions and the sounds themselves are never touched. A cleaned title
 * that an own sound already has is marked as a duplicate.
 */
export async function planStrayTitleClean(
  prisma: PrismaClient,
  username: string,
): Promise<StrayTitlePlan> {
  const plan = await planAlbumTrackTitles(prisma, username)
  const candidates: Array<Omit<StrayTitleRow, 'duplicateOfSoundId'>> = []
  for (const stray of plan.strays) {
    const split = splitAlbumTrackTitle(stray.title, { artistNames: plan.artistNames })
    if (!split || split.title === stray.title) continue
    candidates.push({
      soundId: stray.soundId,
      oldTitle: stray.title,
      newTitle: split.title,
      albumName: split.albumName,
      trackNumber: split.trackNumber,
      reason: stray.reason,
    })
  }
  if (candidates.length === 0) return { username: plan.username, rows: [] }

  const existing = await prisma.sound.findMany({
    where: {
      channel: { userId: plan.userId },
      title: { in: [...new Set(candidates.map((row) => row.newTitle))] },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, title: true },
  })
  const byTitle = new Map<string, string>()
  for (const sound of existing) {
    const key = sound.title.toLowerCase()
    if (!byTitle.has(key)) byTitle.set(key, sound.id)
  }
  return {
    username: plan.username,
    rows: candidates.map((row) => ({
      ...row,
      duplicateOfSoundId: byTitle.get(row.newTitle.toLowerCase()) ?? null,
    })),
  }
}

export function describeStrayTitlePlan(
  plan: StrayTitlePlan,
  options: { includeDuplicates: boolean },
): string[] {
  const lines = [`Artist @${plan.username}`]
  if (plan.rows.length === 0) lines.push('No stray titles to clean.')
  for (const row of plan.rows) {
    const skipped = row.duplicateOfSoundId && !options.includeDuplicates
    lines.push(
      `  ${row.soundId} "${row.oldTitle}" -> "${row.newTitle}" (${row.albumName} #${row.trackNumber}; ${row.reason})`,
    )
    if (row.duplicateOfSoundId) {
      lines.push(
        skipped
          ? `    skipped: ${row.duplicateOfSoundId} already has this title (--include-duplicates renames anyway)`
          : `    duplicate title of ${row.duplicateOfSoundId}, renamed anyway`,
      )
    }
  }
  return lines
}

export function rowsToRename(
  plan: StrayTitlePlan,
  options: { includeDuplicates: boolean },
): StrayTitleRow[] {
  return plan.rows.filter((row) => options.includeDuplicates || !row.duplicateOfSoundId)
}

/** Same file shape as the album-title cleaner's backup, so its `--restore`
 * puts these titles back too. */
export function strayBackup(
  plan: StrayTitlePlan,
  options: { includeDuplicates: boolean },
  now: Date = new Date(),
): AlbumTrackTitleBackup {
  return {
    version: 2,
    createdAt: now.toISOString(),
    username: plan.username,
    sounds: rowsToRename(plan, options).map((row) => ({
      id: row.soundId,
      title: row.oldTitle,
      newTitle: row.newTitle,
    })),
    collections: [],
  }
}

/** Renames only a sound whose title is still the planned one, so a title the
 * artist edited since the plan is left alone. */
export async function applyStrayTitleClean(
  prisma: PrismaClient,
  plan: StrayTitlePlan,
  options: { includeDuplicates: boolean },
): Promise<{ renamed: string[]; skipped: string[] }> {
  const renamed: string[] = []
  const skipped: string[] = []
  for (const row of rowsToRename(plan, options)) {
    const { count } = await prisma.sound.updateMany({
      where: { id: row.soundId, title: row.oldTitle },
      data: { title: row.newTitle },
    })
    if (count > 0) renamed.push(row.soundId)
    else skipped.push(`${row.soundId}: title changed since the plan`)
  }
  return { renamed, skipped }
}
