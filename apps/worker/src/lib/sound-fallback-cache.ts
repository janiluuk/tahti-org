// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PrismaClient } from '@tahti/db'
import {
  activeListeningPartyPlayout,
  activeRadioShow,
  quarantineUnplayableSound,
  radioShowPlaybackRows,
  type ActiveRadioShow,
} from '@tahti/db'
import {
  soundPlaybackKey,
  buildFallbackPlaybackRows,
  channelSoundCacheDir,
  interleaveAnnouncements,
  localCacheBasename,
  renderLocalFallbackM3u,
  applyFallbackRotationSync,
  TAHTI_RADIO_SLUG,
  TAHTI_SELECTS_SLUG,
} from '@tahti/shared'
import type { AnnouncementPlaybackRow, FallbackPlaybackRow } from '@tahti/shared'
import { downloadToFile, objectByteSize } from './minio.js'

const CACHE_MISSING_AUDIO_REASON =
  'Audio file missing from storage (404) — re-upload before it can play again'

function isNotFoundStorageError(err: unknown): boolean {
  const meta = err as { name?: string; $metadata?: { httpStatusCode?: number } } | null
  return (
    meta?.name === 'NotFound' ||
    meta?.name === 'NoSuchKey' ||
    meta?.$metadata?.httpStatusCode === 404
  )
}

// System (admin-managed) announcement clips, gated on the global kill-switch —
// mirrors apps/api/src/routes/internal/channel-fallback.ts's helper exactly,
// since both paths need identical announcement behavior regardless of
// whether Liquidsoap ends up reading the local cache or the remote M3U.
async function systemAnnouncementRows(prisma: PrismaClient): Promise<AnnouncementPlaybackRow[]> {
  const settings = await prisma.announcementSettings.findUnique({ where: { id: 'global' } })
  if (settings && !settings.systemEnabled) return []

  const clips = await prisma.announcementClip.findMany({
    where: { channelId: null, isEnabled: true },
    select: {
      id: true,
      title: true,
      audioKey: true,
      durationSec: true,
      scheduleMode: true,
      everyNth: true,
    },
  })
  return clips.map((c) => ({
    id: c.id,
    title: c.title,
    playbackKey: c.audioKey,
    durationSec: c.durationSec,
    scheduleMode: c.scheduleMode,
    everyNth: c.everyNth,
  }))
}

async function ownAnnouncementRows(
  prisma: PrismaClient,
  channelId: string,
): Promise<FallbackPlaybackRow[]> {
  const clips = await prisma.announcementClip.findMany({
    where: { channelId, isEnabled: true },
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      title: true,
      audioKey: true,
      durationSec: true,
      scheduleMode: true,
      everyNth: true,
      placement: true,
      targetSoundId: true,
    },
  })
  return clips.map((c) => ({
    id: c.id,
    title: c.title,
    playbackKey: c.audioKey,
    durationSec: c.durationSec,
    scheduleMode: c.scheduleMode,
    everyNth: c.everyNth,
    placement: c.placement,
    targetSoundId: c.targetSoundId,
  }))
}

export type SoundFallbackCacheSummary = {
  downloaded: number
  skipped: number
  pruned: number
}

async function curatedPlaybackRows(
  prisma: PrismaClient,
  channelId: string,
): Promise<FallbackPlaybackRow[]> {
  const curated = await prisma.curatedRotationItem.findMany({
    where: { channelId, sound: { isPublic: true, status: 'READY', unplayableAt: null } },
    orderBy: { position: 'asc' },
    select: {
      sound: {
        select: { id: true, title: true, mp3Key: true, flacKey: true, durationSec: true },
      },
    },
  })
  const rows: FallbackPlaybackRow[] = []
  for (const { sound } of curated) {
    const playbackKey = soundPlaybackKey(sound)
    if (!playbackKey) continue
    rows.push({
      id: sound.id,
      title: sound.title,
      playbackKey,
      durationSec: sound.durationSec,
    })
  }
  return rows
}

/** STREAM-009: mirror fallback rotation pool from MinIO to local disk for Liquidsoap. */
export async function syncChannelSoundFallbackCache(
  prisma: PrismaClient,
  channelId: string,
  cacheRoot: string,
  maxItems = parseInt(process.env.SOUND_CACHE_MAX_ITEMS ?? '24', 10),
): Promise<SoundFallbackCacheSummary> {
  const summary: SoundFallbackCacheSummary = { downloaded: 0, skipped: 0, pruned: 0 }

  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    select: {
      slug: true,
      fallbackMode: true,
      fallbackEnabled: true,
      announcementsEnabled: true,
    },
  })
  if (!channel) return summary

  const isTahtiRadio = channel.slug === TAHTI_RADIO_SLUG
  let baseRows: FallbackPlaybackRow[] = []
  let playlistOrderStable = false
  let show: ActiveRadioShow | null = null
  let showRows: FallbackPlaybackRow[] = []

  const party = await activeListeningPartyPlayout(prisma, channelId)
  if (party) {
    baseRows = party.rows
    playlistOrderStable = true
  } else if (channel.fallbackEnabled || isTahtiRadio) {
    // Prefer curated rotation (Tahti Selects / Radio) — same order as the remote
    // fallback.m3u endpoint. Without this, always-on system channels stay silent
    // because they have CuratedRotationItem rows but zero isFallback sound items.
    show = isTahtiRadio ? await activeRadioShow(prisma, channelId) : null
    showRows = show ? await radioShowPlaybackRows(prisma, show) : []
    const curated = showRows.length > 0 ? [] : await curatedPlaybackRows(prisma, channelId)
    if (showRows.length > 0) {
      baseRows = showRows
      playlistOrderStable = true
    } else if (curated.length > 0) {
      baseRows = curated
      playlistOrderStable = true
    } else {
      const items = channel.fallbackEnabled
        ? await prisma.sound.findMany({
            where: {
              channelId,
              status: 'READY',
              OR: [{ mp3Key: { not: null } }, { flacKey: { not: null } }],
            },
            select: {
              id: true,
              title: true,
              mp3Key: true,
              flacKey: true,
              durationSec: true,
              isFallback: true,
              fallbackOrder: true,
              lastFallbackPlayedAt: true,
              createdAt: true,
            },
          })
        : []
      baseRows = buildFallbackPlaybackRows(items, channel.fallbackMode)
      playlistOrderStable = channel.fallbackMode !== 'shuffle'
    }

    if (baseRows.length === 0 && isTahtiRadio) {
      const selects = await prisma.channel.findUnique({
        where: { slug: TAHTI_SELECTS_SLUG },
        select: { id: true },
      })
      if (selects) {
        baseRows = await curatedPlaybackRows(prisma, selects.id)
        if (baseRows.length > 0) playlistOrderStable = true
      }
    }
  }

  if (!party) baseRows = baseRows.slice(0, maxItems)
  const soundRowIds = new Set(baseRows.map((r) => r.id))

  const [systemAnnouncements, ownAnnouncements] = await Promise.all([
    systemAnnouncementRows(prisma),
    channel.announcementsEnabled ? ownAnnouncementRows(prisma, channelId) : [],
  ])
  if (!party) {
    baseRows = interleaveAnnouncements(baseRows, systemAnnouncements, ownAnnouncements)
  }

  const broadcast = await prisma.broadcast.findFirst({
    where: { channelId, endedAt: null },
    orderBy: { startedAt: 'desc' },
    select: { startedAt: true, wentLiveAt: true },
  })

  let seekOffsetSec: number | undefined
  const syncFrom = party
    ? party.startAt
    : show && showRows.length > 0
      ? show.startedAt
      : broadcast?.startedAt
  if (
    syncFrom &&
    (party || showRows.length > 0 || broadcast?.wentLiveAt == null) &&
    baseRows.length > 0 &&
    playlistOrderStable
  ) {
    const synced = applyFallbackRotationSync(baseRows, syncFrom.getTime(), Date.now())
    baseRows = synced.rows
    seekOffsetSec = synced.position?.offsetSec
  }

  const rows = baseRows
  const channelDir = channelSoundCacheDir(cacheRoot, channelId)
  await mkdir(channelDir, { recursive: true })

  const keepNames = new Set<string>()
  const playableRows: FallbackPlaybackRow[] = []

  for (const row of rows) {
    const basename = localCacheBasename(row.playbackKey)
    const destPath = join(channelDir, basename)

    const remoteSize = await objectByteSize(row.playbackKey)
    if (remoteSize != null) {
      try {
        const local = await stat(destPath)
        if (local.isFile() && local.size === remoteSize) {
          keepNames.add(basename)
          playableRows.push(row)
          summary.skipped++
          continue
        }
      } catch {
        // download below
      }
    }

    try {
      await downloadToFile(row.playbackKey, destPath)
      keepNames.add(basename)
      playableRows.push(row)
      summary.downloaded++
    } catch (err) {
      if (!isNotFoundStorageError(err)) throw err
      await unlink(destPath).catch(() => {})
      console.warn(
        `[sound-fallback-cache] skipping missing object ${row.playbackKey} (${row.id}) on channel ${channelId}`,
      )
      if (soundRowIds.has(row.id)) {
        await quarantineUnplayableSound(prisma, row.id, CACHE_MISSING_AUDIO_REASON).catch(() => {})
      }
    }
  }

  let existing: string[]
  try {
    existing = await readdir(channelDir)
  } catch {
    existing = []
  }

  for (const name of existing) {
    if (name === 'fallback.m3u') continue
    if (keepNames.has(name)) continue
    await unlink(join(channelDir, name))
    summary.pruned++
  }

  const m3u = renderLocalFallbackM3u(playableRows, channelDir, seekOffsetSec)
  await writeFile(join(channelDir, 'fallback.m3u'), m3u, 'utf8')

  return summary
}
