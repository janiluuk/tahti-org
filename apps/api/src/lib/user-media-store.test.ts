// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import {
  pickCanonicalMediaObject,
  planMediaContentDedupe,
  type StoredMediaObject,
} from './user-media-store.js'

const obj = (
  key: string,
  etag: string | null,
  modified: string,
): StoredMediaObject => ({
  key,
  etag,
  sizeBytes: 10,
  lastModified: new Date(modified),
})

describe('planMediaContentDedupe', () => {
  it('keeps one object per etag and prefers a referenced key', () => {
    const a = obj('media/u/old.png', 'abc', '2026-01-01T00:00:00.000Z')
    const b = obj('media/u/new.png', 'abc', '2026-06-01T00:00:00.000Z')
    const c = obj('media/u/other.webp', 'def', '2026-03-01T00:00:00.000Z')
    const { keep, remove } = planMediaContentDedupe([a, b, c], new Set([a.key]))
    expect(keep.map((item) => item.key).sort()).toEqual([a.key, c.key].sort())
    expect(remove.map((item) => item.key)).toEqual([b.key])
  })

  it('keeps the newest when nothing is referenced', () => {
    const a = obj('media/u/old.png', 'abc', '2026-01-01T00:00:00.000Z')
    const b = obj('media/u/new.png', 'abc', '2026-06-01T00:00:00.000Z')
    expect(pickCanonicalMediaObject([a, b], new Set()).key).toBe(b.key)
  })

  it('leaves objects without an etag alone', () => {
    const a = obj('media/u/a.png', null, '2026-01-01T00:00:00.000Z')
    const b = obj('media/u/b.png', null, '2026-02-01T00:00:00.000Z')
    const { keep, remove } = planMediaContentDedupe([a, b], new Set())
    expect(keep).toHaveLength(2)
    expect(remove).toHaveLength(0)
  })
})
