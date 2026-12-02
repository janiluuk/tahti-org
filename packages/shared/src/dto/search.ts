// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'
import { PlaybackGateSchema } from './responses/channels.js'

/** At least one of `q` and `tag` is required (the REST route answers 400
 * otherwise). `tag` narrows tracks only; artists and collections still match
 * on `q` alone. */
export const SearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(100).optional(),
  /** Exact track tag, matched case-insensitively. Same trim + max length as
   * `SoundMetadataFieldsSchema.tags` entries. */
  tag: z.string().trim().min(1).max(40).optional(),
  type: z.enum(['all', 'tracks', 'artists', 'collections']).default('all'),
  count: z.coerce.number().int().min(1).max(50).default(20),
})

export const SearchTrackResultSchema = z.object({
  id: z.string(),
  title: z.string(),
  artistName: z.string(),
  channelSlug: z.string(),
  durationSec: z.number().int().nullable(),
  coverUrl: z.string().nullable(),
  /** Credited channel owner's username, null for a guest credit. */
  artistUsername: z.string().nullable().optional(),
  /** Stream for this viewer, null when gated or embed-only. */
  audioUrl: z.string().nullable().optional(),
  gate: PlaybackGateSchema.optional(),
  embedProvider: z.string().nullable().optional(),
  embedUri: z.string().nullable().optional(),
  /** [0..255] amplitude buckets for the row waveform; null until transcoded. */
  peaks: z.array(z.number()).nullable().optional(),
})

export const SearchArtistResultSchema = z.object({
  username: z.string(),
  displayName: z.string(),
  avatarUrl: z.string().nullable(),
  channelSlug: z.string().nullable(),
})

export const SearchCollectionResultSchema = z.object({
  slug: z.string(),
  name: z.string(),
  coverUrl: z.string().nullable(),
  /** Presigned 640 px copy of the cover for grids. */
  coverThumbUrl: z.string().nullable().optional(),
  ownerUsername: z.string(),
  ownerDisplayName: z.string(),
})

export const SearchResponseSchema = z.object({
  tracks: z.array(SearchTrackResultSchema),
  artists: z.array(SearchArtistResultSchema),
  collections: z.array(SearchCollectionResultSchema),
})

export type SearchResponse = z.infer<typeof SearchResponseSchema>
