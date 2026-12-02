// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { presignedThumbUrl } from './image-thumb.js'
import { presignedGetUrl } from './minio.js'

const ARTWORK_PRESIGN_SEC = 3600

export async function resolveReleaseArtworkUrl(release: {
  artworkUrl: string | null
  artworkKey: string | null
}): Promise<string | null> {
  if (release.artworkKey) {
    return presignedGetUrl(release.artworkKey, ARTWORK_PRESIGN_SEC)
  }
  return release.artworkUrl
}

/** Artwork URL plus a presigned 640 px copy for grids and rows. */
export async function resolveReleaseArtwork(release: {
  artworkUrl: string | null
  artworkKey: string | null
}): Promise<{ artworkUrl: string | null; artworkThumbUrl: string | null }> {
  if (!release.artworkKey) return { artworkUrl: release.artworkUrl, artworkThumbUrl: null }
  const [artworkUrl, artworkThumbUrl] = await Promise.all([
    presignedGetUrl(release.artworkKey, ARTWORK_PRESIGN_SEC),
    presignedThumbUrl(release.artworkKey, ARTWORK_PRESIGN_SEC),
  ])
  return { artworkUrl, artworkThumbUrl }
}
