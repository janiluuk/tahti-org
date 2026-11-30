// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { assignPresetCovers, prisma } from '@tahti/db'
import { resolveEmbedProviderCovers } from '@tahti/shared'

const BATCH_SIZE = 100
const PRESET_UPGRADE_BATCH = 25
const PROVIDER_BUDGET_MS = 60_000
const PROVIDER_CAP = 50

const embedSelect = { id: true, embedProvider: true, embedUri: true, embedSourceUrl: true } as const

/** Nightly version of the artist's "Fill missing covers": embedded sounds
 * with no banner get the provider's cover, the rest an artwork preset.
 * Embedded sounds that only have a preset get the provider's cover once the
 * provider has one (older imports stored a preset without asking). */
export async function processEmbedCoverBackfillJob(): Promise<{
  matched: number
  fromProvider: number
  fromPresets: number
  presetsReplaced: number
}> {
  const rows = await prisma.sound.findMany({
    where: { bannerUrl: null, embedProvider: { not: null } },
    select: embedSelect,
    take: BATCH_SIZE,
    orderBy: { createdAt: 'asc' },
  })
  let fromProvider = 0
  let fromPresets = 0
  if (rows.length > 0) {
    const { covers } = await resolveEmbedProviderCovers(rows, {
      cap: PROVIDER_CAP,
      budgetMs: PROVIDER_BUDGET_MS,
    })
    for (const [id, bannerUrl] of covers) {
      await prisma.sound.update({ where: { id }, data: { bannerUrl } })
    }
    fromProvider = covers.size
    const rest = rows.filter((row) => !covers.has(row.id)).map((row) => row.id)
    fromPresets = rest.length > 0 ? await assignPresetCovers(prisma, 'sound', rest) : 0
  }

  const presetRows = await prisma.sound.findMany({
    where: { embedProvider: { not: null }, bannerUrl: { contains: '/artwork-presets/' } },
    select: embedSelect,
    take: PRESET_UPGRADE_BATCH,
    orderBy: { createdAt: 'asc' },
  })
  let presetsReplaced = 0
  if (presetRows.length > 0) {
    const { covers } = await resolveEmbedProviderCovers(presetRows, {
      cap: PRESET_UPGRADE_BATCH,
      budgetMs: PROVIDER_BUDGET_MS,
    })
    for (const [id, bannerUrl] of covers) {
      await prisma.sound.update({ where: { id }, data: { bannerUrl } })
    }
    presetsReplaced = covers.size
  }

  return { matched: rows.length, fromProvider, fromPresets, presetsReplaced }
}
