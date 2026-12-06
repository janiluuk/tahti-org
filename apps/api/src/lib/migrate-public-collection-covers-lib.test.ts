// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import { PUBLIC_COLLECTION_COVER_PREFIX } from './collection-cover.js'
import {
  parsePublicCoverMigrateArgs,
  publicCollectionCoverDestKey,
} from './migrate-public-collection-covers-lib.js'

describe('parsePublicCoverMigrateArgs', () => {
  it('defaults to dry-run with limit 100', () => {
    expect(parsePublicCoverMigrateArgs([])).toEqual({ dryRun: true, limit: 100 })
  })

  it('turns dry-run off with --apply', () => {
    expect(parsePublicCoverMigrateArgs(['--apply'])).toEqual({ dryRun: false, limit: 100 })
  })

  it('lets --dry-run win after --apply', () => {
    expect(parsePublicCoverMigrateArgs(['--apply', '--dry-run'])).toEqual({
      dryRun: true,
      limit: 100,
    })
  })

  it('parses --limit', () => {
    expect(parsePublicCoverMigrateArgs(['--limit', '50'])).toEqual({
      dryRun: true,
      limit: 50,
    })
  })
})

describe('publicCollectionCoverDestKey', () => {
  it('builds the public prefix path from the source file name', () => {
    expect(
      publicCollectionCoverDestKey('yaniho', 'favorites', 'collections/yaniho/favorites/cover.jpg'),
    ).toBe(`${PUBLIC_COLLECTION_COVER_PREFIX}yaniho/favorites/cover.jpg`)
  })
})
