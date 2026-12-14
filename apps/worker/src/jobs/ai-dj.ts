// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import ffmpeg from 'fluent-ffmpeg'
import { aiDjStationPool, type AiDjPoolTrack, type PrismaClient } from '@tahti/db'
import {
  DEFAULT_AI_DJ_TEMPLATES,
  DEFAULT_AI_DJ_TONE,
  aiDjBreakEvery,
  aiDjSegmentTtlMs,
  buildAiDjFactCheckMessages,
  buildAiDjSegmentMessages,
  cleanTrackTitle,
  disallowedLinks,
  extractJsonObject,
  guessMusicEvent,
  isGenericBio,
  soundPlaybackKey,
  parseAiDjFactCheck,
  parseAiDjText,
  type AiDjLanguage,
  type AiDjSegmentKind,
} from '@tahti/shared'
import { createLocalAiClient, localAiConfigFromEnv, type LocalAiClient } from '../lib/localai.js'
import { presignedGetUrl, putObjectBytes } from '../lib/minio.js'
import { queueChannelTrack } from '../lib/orchestrator.js'

/** Never let the review queue grow past this per station. */
const MAX_PENDING_PER_STATION = 30

interface SegmentDraft {
  channelId: string
  kind: AiDjSegmentKind
  language: AiDjLanguage
  facts: Record<string, unknown>
  allowedLinks: string[]
  targetSoundId?: string
  requestId?: string
}

export interface AiDjDeps {
  ai: Pick<LocalAiClient, 'chat' | 'speech' | 'configured'>
  now?: () => Date
}

function defaultDeps(): AiDjDeps {
  return { ai: createLocalAiClient(localAiConfigFromEnv()) }
}

async function loadSettings(prisma: PrismaClient) {
  return prisma.aiDjSettings.findUnique({ where: { id: 'global' } })
}

function trackFacts(track: AiDjPoolTrack) {
  return {
    title: cleanTrackTitle(track.title, { artistName: track.artistName }),
    artist: track.artistName,
    genre: track.genre ?? undefined,
    notes: track.description?.trim().slice(0, 300) || undefined,
  }
}

/** Writes one segment and runs the link and fact guards. */
export async function writeAiDjSegment(
  prisma: PrismaClient,
  ai: AiDjDeps['ai'],
  draft: SegmentDraft,
  opts: { requireReview: boolean; stationName: string; expiresAt: Date },
) {
  const custom = await prisma.aiDjPromptTemplate.findUnique({
    where: { kind_language: { kind: draft.kind, language: draft.language } },
  })
  const template = custom?.body ?? DEFAULT_AI_DJ_TEMPLATES[draft.kind][draft.language]
  const tone = custom?.tone?.trim() || DEFAULT_AI_DJ_TONE[draft.language]
  const facts = { ...draft.facts, allowedLinks: draft.allowedLinks }

  let text: string | null = null
  let failure: string | null = null
  try {
    text = parseAiDjText(
      await ai.chat(
        buildAiDjSegmentMessages({
          language: draft.language,
          template,
          tone,
          facts: draft.facts,
          allowedLinks: draft.allowedLinks,
          stationName: opts.stationName,
        }),
      ),
    )
    if (!text) failure = 'The model did not return a script'
  } catch (error) {
    failure = `Model error: ${error instanceof Error ? error.message : String(error)}`
  }

  if (text) {
    const badLinks = disallowedLinks(text, draft.allowedLinks)
    if (badLinks.length) failure = `Names a link that is not in the facts: ${badLinks.join(', ')}`
  }
  if (text && !failure) {
    const unsupported = parseAiDjFactCheck(
      await ai.chat(buildAiDjFactCheckMessages(text, draft.facts)).catch(() => ''),
    )
    if (unsupported === null) failure = 'Fact check did not answer'
    else if (unsupported.length) failure = `Claims not in the facts: ${unsupported.join('; ')}`
  }

  const needsReview = opts.requireReview || draft.language === 'fi'
  return prisma.aiDjSegment.create({
    data: {
      channelId: draft.channelId,
      kind: draft.kind,
      language: draft.language,
      text: text ?? '',
      facts: facts as object,
      status: failure ? 'FAILED' : needsReview ? 'PENDING_REVIEW' : 'APPROVED',
      rejectReason: failure,
      targetSoundId: draft.targetSoundId ?? null,
      requestId: draft.requestId ?? null,
      expiresAt: opts.expiresAt,
    },
    select: { id: true, status: true },
  })
}

async function hasLiveSegment(
  prisma: PrismaClient,
  channelId: string,
  language: string,
  now: Date,
  where: { kind?: AiDjSegmentKind; targetSoundId?: string },
) {
  const found = await prisma.aiDjSegment.findFirst({
    where: {
      channelId,
      language,
      ...where,
      status: { in: ['PENDING_REVIEW', 'APPROVED'] },
      expiresAt: { gt: now },
    },
    select: { id: true },
  })
  return found != null
}

async function upcomingMusicEvents(prisma: PrismaClient, ai: AiDjDeps['ai'], now: Date) {
  const events = await prisma.artistEvent.findMany({
    where: {
      status: 'PUBLISHED',
      visibility: 'PUBLIC',
      startAt: { gte: now, lte: new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000) },
    },
    orderBy: { startAt: 'asc' },
    take: 20,
    select: {
      id: true,
      title: true,
      description: true,
      place: true,
      location: true,
      startAt: true,
    },
  })
  const music: typeof events = []
  for (const event of events) {
    let isMusic = guessMusicEvent(event.title, event.description)
    if (isMusic === null) {
      const reply = await ai
        .chat([
          {
            role: 'system',
            content:
              'Is this listing a music event (concert, gig, club night, DJ set)? Answer JSON only: {"music": true|false}. /no_think',
          },
          { role: 'user', content: `${event.title}\n${(event.description ?? '').slice(0, 400)}` },
        ])
        .catch(() => '')
      isMusic = extractJsonObject(reply)?.music === true
    }
    if (isMusic) music.push(event)
    if (music.length >= 4) break
  }
  return music
}

async function newReleases(prisma: PrismaClient, now: Date) {
  const releases = await prisma.release.findMany({
    where: {
      state: 'PUBLISHED',
      publishedAt: { gte: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000), lte: now },
      user: { channel: { aiDjOptOut: false } },
    },
    orderBy: { publishedAt: 'desc' },
    take: 5,
    select: {
      title: true,
      smartLinkSlug: true,
      user: { select: { username: true, displayName: true } },
    },
  })
  return releases.map((r) => ({
    title: r.title,
    artist: r.user.displayName?.trim() || r.user.username,
    link: `/r/${r.smartLinkSlug}`,
  }))
}

export async function processAiDjGenerateJob(
  prisma: PrismaClient,
  deps: AiDjDeps = defaultDeps(),
): Promise<Record<string, unknown>> {
  const settings = await loadSettings(prisma)
  if (!settings?.enabled) return { skipped: 'off' }
  if (!deps.ai.configured) return { skipped: 'AI_DJ_LOCALAI_HOSTS not set' }
  const now = deps.now?.() ?? new Date()
  const perRun = Math.max(1, Math.ceil(8 / aiDjBreakEvery(settings.chattiness)))
  const summary: Record<string, number> = { written: 0, failed: 0 }

  for (const slug of settings.stationSlugs) {
    const station = await prisma.channel.findUnique({
      where: { slug },
      select: { id: true, slug: true, user: { select: { displayName: true, username: true } } },
    })
    if (!station) continue
    const pending = await prisma.aiDjSegment.count({
      where: { channelId: station.id, status: 'PENDING_REVIEW' },
    })
    if (pending >= MAX_PENDING_PER_STATION) continue

    const stationName = station.user.displayName?.trim() || station.slug
    const pool = (await aiDjStationPool(prisma, station)).filter((t) => !t.artistOptedOut)
    const drafts: SegmentDraft[] = []

    for (const language of settings.languages as AiDjLanguage[]) {
      const requests = await prisma.songRequest.findMany({
        where: { channelId: station.id, status: 'PENDING' },
        orderBy: { createdAt: 'asc' },
        take: 3,
      })
      for (const request of requests) {
        const track = pool.find((t) => t.id === request.soundId)
        if (!track) {
          await prisma.songRequest.update({
            where: { id: request.id },
            data: { status: 'DECLINED' },
          })
          continue
        }
        drafts.push({
          channelId: station.id,
          kind: 'REQUEST',
          language,
          facts: {
            ...trackFacts(track),
            requestedBy: request.requesterName,
            message: request.message ?? undefined,
          },
          allowedLinks: [`/u/${track.artistSlug}`],
          targetSoundId: track.id,
          requestId: request.id,
        })
      }

      if (!(await hasLiveSegment(prisma, station.id, language, now, { kind: 'STATION_ID' }))) {
        drafts.push({
          channelId: station.id,
          kind: 'STATION_ID',
          language,
          facts: { station: stationName, listenerSupported: true, ads: false },
          allowedLinks: ['/join'],
        })
      }

      if (!(await hasLiveSegment(prisma, station.id, language, now, { kind: 'NEW_RELEASES' }))) {
        const releases = await newReleases(prisma, now)
        if (releases.length) {
          drafts.push({
            channelId: station.id,
            kind: 'NEW_RELEASES',
            language,
            facts: { releases: releases.map(({ title, artist }) => ({ title, artist })) },
            allowedLinks: releases.map((r) => r.link),
          })
        }
      }

      if (!(await hasLiveSegment(prisma, station.id, language, now, { kind: 'EVENTS' }))) {
        const events = await upcomingMusicEvents(prisma, deps.ai, now)
        if (events.length) {
          drafts.push({
            channelId: station.id,
            kind: 'EVENTS',
            language,
            facts: {
              shows: events.map((e) => ({
                title: e.title,
                venue: e.place,
                city: e.location,
                date: e.startAt.toISOString().slice(0, 10),
              })),
            },
            allowedLinks: events.map((e) => `/events/${e.id}`),
          })
        }
      }

      let budget = perRun
      for (const track of pool) {
        if (budget <= 0) break
        if (await hasLiveSegment(prisma, station.id, language, now, { targetSoundId: track.id }))
          continue
        const withFact = !isGenericBio(track.artistBio) && budget % 2 === 0
        drafts.push({
          channelId: station.id,
          kind: withFact ? 'ARTIST_FACT' : 'TRACK_INTRO',
          language,
          facts: withFact
            ? { ...trackFacts(track), bio: track.artistBio!.trim().slice(0, 600) }
            : trackFacts(track),
          allowedLinks: [`/u/${track.artistSlug}`],
          targetSoundId: track.id,
        })
        budget--
      }
    }

    for (const draft of drafts) {
      const expiresAt = new Date(now.getTime() + aiDjSegmentTtlMs(draft.kind))
      const segment = await writeAiDjSegment(prisma, deps.ai, draft, {
        requireReview: settings.requireReview,
        stationName,
        expiresAt,
      })
      if (segment.status === 'FAILED') summary.failed!++
      else summary.written!++
      if (draft.requestId && segment.status !== 'FAILED') {
        await prisma.songRequest.update({
          where: { id: draft.requestId },
          data: { status: 'SCHEDULED' },
        })
      }
    }
  }
  return summary
}

function toBroadcastMp3(inputPath: string, outputPath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    ffmpeg(inputPath)
      .audioFilters(['loudnorm=I=-14:TP=-1.5:LRA=11', 'apad=pad_dur=0.4'])
      .audioCodec('libmp3lame')
      .audioBitrate('192k')
      .audioFrequency(44100)
      .audioChannels(2)
      .on('error', reject)
      .on('end', () => {
        ffmpeg.ffprobe(outputPath, (error, data) =>
          error ? reject(error) : resolve(Math.max(1, Math.round(data.format.duration ?? 1))),
        )
      })
      .save(outputPath)
  })
}

export interface AiDjRenderDeps extends AiDjDeps {
  encode?: (wav: Buffer) => Promise<{ mp3: Buffer; durationSec: number }>
  upload?: (key: string, body: Buffer) => Promise<void>
}

async function encodeWithFfmpeg(wav: Buffer) {
  const dir = await mkdtemp(path.join(tmpdir(), 'ai-dj-'))
  try {
    const input = path.join(dir, 'in.wav')
    const output = path.join(dir, 'out.mp3')
    await writeFile(input, wav)
    const durationSec = await toBroadcastMp3(input, output)
    return { mp3: await readFile(output), durationSec }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** Voices approved segments that have no audio yet. */
export async function processAiDjRenderJob(
  prisma: PrismaClient,
  deps: AiDjRenderDeps = defaultDeps(),
): Promise<Record<string, unknown>> {
  const settings = await loadSettings(prisma)
  if (!settings?.enabled) return { skipped: 'off' }
  if (!deps.ai.configured) return { skipped: 'AI_DJ_LOCALAI_HOSTS not set' }
  const now = deps.now?.() ?? new Date()
  const encode = deps.encode ?? encodeWithFfmpeg
  const upload =
    deps.upload ?? ((key: string, body: Buffer) => putObjectBytes(key, body, 'audio/mpeg'))

  const segments = await prisma.aiDjSegment.findMany({
    where: {
      status: 'APPROVED',
      audioKey: null,
      expiresAt: { gt: now },
      OR: [
        { renderStatus: null },
        { renderStatus: 'PROCESSING', updatedAt: { lt: new Date(now.getTime() - 30 * 60 * 1000) } },
      ],
    },
    orderBy: { createdAt: 'asc' },
    take: 10,
  })

  let rendered = 0
  let failed = 0
  for (const segment of segments) {
    await prisma.aiDjSegment.update({
      where: { id: segment.id },
      data: { renderStatus: 'PROCESSING' },
    })
    try {
      const wav = await deps.ai.speech(segment.text, segment.language as AiDjLanguage)
      const { mp3, durationSec } = await encode(wav)
      const key = `ai-dj/${segment.channelId}/${segment.id}.mp3`
      await upload(key, mp3)
      await prisma.aiDjSegment.update({
        where: { id: segment.id },
        data: { audioKey: key, durationSec, renderStatus: 'READY', renderError: null },
      })
      rendered++
    } catch (error) {
      await prisma.aiDjSegment.update({
        where: { id: segment.id },
        data: {
          renderStatus: 'ERROR',
          renderError: (error instanceof Error ? error.message : String(error)).slice(0, 500),
        },
      })
      failed++
    }
  }
  return { rendered, failed }
}

export interface AiDjQueueDeps {
  now?: () => Date
  presign?: (key: string) => Promise<string>
  push?: (channelId: string, url: string) => Promise<boolean>
}

/** Liquidsoap fetches presigned links through its s3get: protocol (see
 * liquidsoap-channel.liq.template), as it does for the fallback playlist. */
const QUEUE_URL_TTL_SEC = 6 * 60 * 60
const MAX_QUEUED_PER_STATION = 2

/** Plays requests next instead of waiting for the track to come round in the
 * rotation: once a request's shoutout is voiced, the shoutout and then the
 * track go into the station's jump queue. A station that isn't running keeps
 * the request for the rotation, where the shoutout is spliced in before the
 * track as before. */
export async function processAiDjQueueJob(
  prisma: PrismaClient,
  deps: AiDjQueueDeps = {},
): Promise<Record<string, unknown>> {
  const settings = await loadSettings(prisma)
  if (!settings?.enabled) return { skipped: 'off' }
  const now = deps.now?.() ?? new Date()
  const presign = deps.presign ?? ((key: string) => presignedGetUrl(key, QUEUE_URL_TTL_SEC))
  const push = deps.push ?? queueChannelTrack

  const stations = await prisma.channel.findMany({
    where: { slug: { in: settings.stationSlugs } },
    select: { id: true },
  })
  const segments = await prisma.aiDjSegment.findMany({
    where: {
      channelId: { in: stations.map((station) => station.id) },
      kind: 'REQUEST',
      status: 'APPROVED',
      renderStatus: 'READY',
      audioKey: { not: null },
      requestId: { not: null },
      targetSoundId: { not: null },
      expiresAt: { gt: now },
    },
    orderBy: { createdAt: 'asc' },
    select: { id: true, channelId: true, audioKey: true, requestId: true, targetSoundId: true },
  })
  const scheduled = new Set(
    (
      await prisma.songRequest.findMany({
        where: {
          id: { in: segments.map((segment) => segment.requestId!) },
          status: 'SCHEDULED',
        },
        select: { id: true },
      })
    ).map((request) => request.id),
  )

  const handled = new Set<string>()
  const perStation = new Map<string, number>()
  const offline = new Set<string>()
  let queued = 0
  let declined = 0
  for (const segment of segments) {
    const requestId = segment.requestId!
    if (!scheduled.has(requestId) || handled.has(requestId) || offline.has(segment.channelId))
      continue
    if ((perStation.get(segment.channelId) ?? 0) >= MAX_QUEUED_PER_STATION) continue
    handled.add(requestId)

    const sound = await prisma.sound.findUnique({
      where: { id: segment.targetSoundId! },
      select: {
        status: true,
        mp3Key: true,
        flacKey: true,
        channel: { select: { aiDjOptOut: true } },
      },
    })
    const trackKey = sound?.status === 'READY' ? soundPlaybackKey(sound) : null
    if (!sound || !trackKey || sound.channel.aiDjOptOut) {
      await prisma.songRequest.update({ where: { id: requestId }, data: { status: 'DECLINED' } })
      await prisma.aiDjSegment.updateMany({ where: { requestId }, data: { expiresAt: now } })
      declined++
      continue
    }

    if (!(await push(segment.channelId, `s3get:${await presign(segment.audioKey!)}`))) {
      offline.add(segment.channelId)
      continue
    }
    await push(segment.channelId, `s3get:${await presign(trackKey)}`)
    await prisma.songRequest.update({ where: { id: requestId }, data: { status: 'PLAYED' } })
    await prisma.aiDjSegment.updateMany({ where: { requestId }, data: { expiresAt: now } })
    perStation.set(segment.channelId, (perStation.get(segment.channelId) ?? 0) + 1)
    queued++
  }
  return { queued, declined, offline: offline.size }
}
