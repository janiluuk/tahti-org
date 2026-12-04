// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { Job } from 'bullmq'
import { randomBytes } from 'node:crypto'
import { Readable } from 'node:stream'
import { prisma } from '@tahti/db'
import { contentTypeForHearthisEmbed, extensionFromDriveFile } from '@tahti/shared'
import { createHearthisClient } from '@tahti/hearthis'
import { uploadStream } from '../lib/minio.js'
import { enqueueTranscodeSound } from '../lib/queue.js'

const hearthis = createHearthisClient()

export async function processHearthisEmbedLocalizationJob(job: Job): Promise<void> {
  const { soundId, trackUrl } = job.data as {
    soundId: string
    trackUrl: string
  }
  const sound = await prisma.sound.findUnique({
    where: { id: soundId },
    select: {
      id: true,
      source: true,
      rawKey: true,
      contentType: true,
      durationSec: true,
      channel: { select: { slug: true } },
    },
  })
  if (!sound || sound.rawKey || sound.source !== 'HEARTHIS_EMBED') return

  const track = await hearthis.getTrackByUrl(trackUrl)
  if (track.downloadable !== '1' || !track.download_url) return

  const response = await fetch(track.download_url)
  if (!response.ok || !response.body) {
    throw new Error(`hearthis.at download failed (${response.status})`)
  }

  const mimeType = response.headers.get('content-type') ?? 'application/octet-stream'
  const contentLengthHeader = response.headers.get('content-length')
  const contentLength = contentLengthHeader ? Number(contentLengthHeader) : undefined
  const extension = extensionFromDriveFile(track.download_filename ?? track.title, mimeType)
  const rawKey = `raw/${sound.channel.slug}/${randomBytes(8).toString('hex')}.${extension}`
  const stream = Readable.fromWeb(response.body as ReadableStream<Uint8Array>)

  // Real audio now backs this row — drop embed fields, but keep DJ_SET when
  // the import already tagged a long set (or re-derive from duration).
  const contentType =
    sound.contentType === 'DJ_SET' || sound.contentType === 'TRACK'
      ? sound.contentType
      : contentTypeForHearthisEmbed(sound.durationSec ?? 0)

  await uploadStream(rawKey, stream, mimeType, contentLength)
  await prisma.sound.update({
    where: { id: sound.id },
    data: {
      rawKey,
      fileSizeBytes: BigInt(contentLength ?? 0),
      source: 'HEARTHIS',
      status: 'PENDING',
      contentType,
      embedUri: null,
      embedProvider: null,
      embedSourceUrl: null,
    },
  })
  await enqueueTranscodeSound(sound.id)
}
