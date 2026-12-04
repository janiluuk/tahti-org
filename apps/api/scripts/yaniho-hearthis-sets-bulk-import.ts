// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>
/**
 * Import missing hearthis.at playlist tracks as HEARTHIS_EMBED sounds into
 * an artist's Studio collection. Skips URLs already present as embedSourceUrl
 * or embedUri. Tags long tracks as DJ_SET (same heuristic as the import route).
 *
 * Default: username yaniho, set permalink 378936-9675121 ("Recorded sets from
 * gigs"), collection slug "sets". Dry run prints the plan; --apply writes.
 *
 *   tsx apps/api/scripts/yaniho-hearthis-sets-bulk-import.ts
 *   tsx apps/api/scripts/yaniho-hearthis-sets-bulk-import.ts --apply
 *   tsx apps/api/scripts/yaniho-hearthis-sets-bulk-import.ts --from-json /tmp/tracks.json --apply
 */

import { readFileSync } from 'node:fs'
import { prisma, soundOwnerDefaults } from '@tahti/db'
import { createHearthisClient, hearthisTrackArtworkUrl, type HearthisTrack } from '@tahti/hearthis'
import { contentTypeForHearthisEmbed, mapGenre } from '@tahti/shared'
import { assignPresetCovers } from '../src/lib/artwork-presets.js'
import { nextCollectionPosition } from '../src/routes/collections/helpers.js'

const DEFAULT_USERNAME = 'yaniho'
const DEFAULT_SET = '378936-9675121'
const DEFAULT_COLLECTION = 'sets'
/** hearthis.at ignores page offsets for set tracks and returns the full list
 * every time — one request with a high count is enough. */
const SET_FETCH_COUNT = 500

const USAGE =
  'Usage: tsx yaniho-hearthis-sets-bulk-import.ts [--username u] [--set permalink] [--collection slug] [--apply] [--from-json path]'

function parseArgs(argv: string[]) {
  const args = {
    username: DEFAULT_USERNAME,
    setPermalink: DEFAULT_SET,
    collectionSlug: DEFAULT_COLLECTION,
    apply: false,
    fromJson: null as string | null,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--apply') args.apply = true
    else if (arg === '--username') {
      const value = argv[++i]
      if (!value) throw new Error(`--username needs a value\n${USAGE}`)
      args.username = value
    } else if (arg === '--set') {
      const value = argv[++i]
      if (!value) throw new Error(`--set needs a value\n${USAGE}`)
      args.setPermalink = value
    } else if (arg === '--collection') {
      const value = argv[++i]
      if (!value) throw new Error(`--collection needs a value\n${USAGE}`)
      args.collectionSlug = value
    } else if (arg === '--from-json') {
      const value = argv[++i]
      if (!value) throw new Error(`--from-json needs a path\n${USAGE}`)
      args.fromJson = value
    } else if (arg.startsWith('-')) throw new Error(`Unknown option ${arg}\n${USAGE}`)
    else throw new Error(`Unexpected argument ${arg}\n${USAGE}`)
  }
  return args
}

async function fetchAllSetTracks(
  hearthis: ReturnType<typeof createHearthisClient>,
  setPermalink: string,
): Promise<HearthisTrack[]> {
  const started = Date.now()
  const batch = await hearthis.getSetTracks(setPermalink, {
    page: 1,
    count: SET_FETCH_COUNT,
  })
  console.log(`  fetched ${batch.length} tracks (${Date.now() - started}ms)`)
  return batch
}

function alreadyImported(
  track: HearthisTrack,
  existingUrls: ReadonlySet<string>,
  existingEmbedIds: ReadonlySet<string>,
): boolean {
  if (existingEmbedIds.has(track.id)) return true
  if (track.permalink_url && existingUrls.has(track.permalink_url)) return true
  const trimmed = track.permalink_url?.replace(/\/$/, '') ?? ''
  if (trimmed && existingUrls.has(trimmed)) return true
  if (trimmed && existingUrls.has(`${trimmed}/`)) return true
  return false
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const hearthis = createHearthisClient()

  const user = await prisma.user.findUnique({
    where: { username: args.username },
    select: {
      id: true,
      username: true,
      channel: { select: { id: true, slug: true } },
    },
  })
  if (!user?.channel) {
    throw new Error(`No channel for username ${args.username}`)
  }

  const collection = await prisma.collection.findFirst({
    where: { userId: user.id, slug: args.collectionSlug },
    select: { id: true, name: true, slug: true },
  })
  if (!collection) {
    throw new Error(`Collection "${args.collectionSlug}" not found for @${args.username}`)
  }

  const existing = await prisma.sound.findMany({
    where: {
      channelId: user.channel.id,
      OR: [{ embedSourceUrl: { not: null } }, { embedUri: { not: null } }],
    },
    select: { embedSourceUrl: true, embedUri: true },
  })
  const existingUrls = new Set(
    existing.flatMap((row) => (row.embedSourceUrl ? [row.embedSourceUrl] : [])),
  )
  const existingEmbedIds = new Set(existing.flatMap((row) => (row.embedUri ? [row.embedUri] : [])))

  let tracks: HearthisTrack[]
  if (args.fromJson) {
    console.log(`Loading tracks from ${args.fromJson}…`)
    const raw = JSON.parse(readFileSync(args.fromJson, 'utf8')) as HearthisTrack[]
    if (!Array.isArray(raw)) throw new Error(`--from-json must be a track array`)
    tracks = raw
  } else {
    console.log(`Fetching hearthis set ${args.setPermalink}…`)
    tracks = await fetchAllSetTracks(hearthis, args.setPermalink)
  }
  const toImport = tracks.filter((track) => !alreadyImported(track, existingUrls, existingEmbedIds))
  const skipped = tracks.length - toImport.length

  const plan = toImport.map((track) => {
    const durationSec = Number.parseInt(track.duration, 10) || 0
    return {
      id: track.id,
      title: track.title,
      url: track.permalink_url,
      durationSec,
      contentType: contentTypeForHearthisEmbed(durationSec),
      coverUrl: hearthisTrackArtworkUrl(track),
      genre: track.genre ?? null,
    }
  })

  console.log(
    JSON.stringify(
      {
        dryRun: !args.apply,
        username: args.username,
        channel: user.channel.slug,
        collection: { id: collection.id, slug: collection.slug, name: collection.name },
        setPermalink: args.setPermalink,
        setTrackCount: tracks.length,
        alreadyPresent: skipped,
        willImport: plan.length,
        djSets: plan.filter((p) => p.contentType === 'DJ_SET').length,
        tracks: plan.filter((p) => p.contentType === 'TRACK').length,
        samples: plan.slice(0, 15),
      },
      null,
      2,
    ),
  )

  if (!args.apply) {
    console.log('DRY RUN: nothing written. Add --apply to import.')
    return
  }

  const ownerDefaults = await soundOwnerDefaults(prisma, user.channel.id)
  let imported = 0
  for (const item of plan) {
    const sound = await prisma.sound.create({
      data: {
        channelId: user.channel.id,
        title: item.title,
        durationSec: item.durationSec,
        source: 'HEARTHIS_EMBED',
        qualityBadge: 'EMBED_ONLY',
        contentType: item.contentType,
        embedUri: item.id,
        embedProvider: 'HEARTHIS',
        embedSourceUrl: item.url,
        status: 'READY',
        isPublic: true,
        bannerUrl: item.coverUrl,
        ...(item.genre ? mapGenre(item.genre) : {}),
        ...ownerDefaults,
      },
      select: { id: true },
    })
    await assignPresetCovers(prisma, 'sound', [sound.id])
    await prisma.collectionItem.create({
      data: {
        collectionId: collection.id,
        soundId: sound.id,
        position: await nextCollectionPosition(prisma, collection.id),
      },
    })
    imported += 1
    if (imported % 25 === 0) console.log(`…imported ${imported}/${plan.length}`)
  }
  console.log(`Imported ${imported} sounds into ${collection.slug}.`)
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
