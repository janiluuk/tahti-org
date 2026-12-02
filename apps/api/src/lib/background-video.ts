// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { backgroundVideoKeyFromUrl, backgroundVideoKeyOwner } from '@tahti/shared'
import { config } from '../config.js'
import { enqueueTranscodeBackdropVideo } from './queue.js'

/**
 * Queues device-friendly copies for a collection or sound background video
 * the owner just set. Channel backdrop uploads are queued at upload, and
 * anything missed here is picked up by the nightly `backdrop-video-backfill`.
 */
export async function queueBackgroundVideoCopies(
  next: string | null | undefined,
  previous: string | null | undefined,
  owner: { id: string; username: string },
): Promise<void> {
  if (!next || next === previous) return
  const key = backgroundVideoKeyFromUrl(next, config.minio.bucket)
  if (!key || key.startsWith('channel-backdrops/')) return
  const keyOwner = backgroundVideoKeyOwner(key)
  if (keyOwner !== owner.username && keyOwner !== owner.id) return
  await enqueueTranscodeBackdropVideo(key)
}
