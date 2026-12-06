// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { PUBLIC_COLLECTION_COVER_PREFIX } from './collection-cover.js'

export function parsePublicCoverMigrateArgs(argv: string[]) {
  let dryRun = true
  let limit = 100
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--apply') dryRun = false
    if (arg === '--dry-run') dryRun = true
    if (arg === '--limit') {
      const n = Number(argv[++i])
      if (Number.isFinite(n) && n >= 0) limit = Math.floor(n)
    }
  }
  return { dryRun, limit }
}

export function publicCollectionCoverDestKey(
  ownerUsername: string,
  slug: string,
  sourceKey: string,
): string {
  const file = sourceKey.split('/').pop() || 'cover'
  return `${PUBLIC_COLLECTION_COVER_PREFIX}${ownerUsername}/${slug}/${file}`
}
