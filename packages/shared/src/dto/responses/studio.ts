// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'
import { RadioFeatureHistorySchema } from './radio.js'
import { RadioSubmissionItemViewSchema } from '../radio-submissions.js'

export const LooseRecordSchema = z.record(z.string(), z.unknown())

export const AdminRadioEligibleChannelSchema = z.object({
  channelId: z.string(),
  slug: z.string(),
  artistName: z.string(),
  lastFeaturedAt: z.coerce.date().nullable(),
})

export const AdminRadioStatusSchema = z.object({
  nowPlaying: z.unknown(),
  eligible: z.array(AdminRadioEligibleChannelSchema),
  history: RadioFeatureHistorySchema,
  optedOut: z.array(
    z.object({
      channelId: z.string(),
      slug: z.string(),
      artistName: z.string(),
      username: z.string(),
      isLive: z.boolean(),
    }),
  ),
})

export const InternalRadioCurrentLiveSchema = z.array(
  AdminRadioEligibleChannelSchema.extend({ hlsUrl: z.string() }),
)

export const AdminRadioSubmissionAudioSchema = z.object({
  audioUrl: z.string(),
  title: z.string(),
  artistName: z.string(),
  soundId: z.string(),
})

export const ChannelKindResultSchema = z.object({
  slug: z.string(),
  channelKind: z.string(),
})

export const ChannelProvisionedSchema = z.object({ slug: z.string() })

export const AnnouncementPreviewQueuedSchema = z.object({
  renderToken: z.string(),
  draftStatus: z.string(),
})

export const RecentBroadcastListSchema = z.object({
  broadcasts: z.array(
    z.object({
      id: z.string(),
      title: z.string().nullable(),
      source: z.string(),
      startedAt: z.string(),
      endedAt: z.string().nullable(),
      recordingKey: z.string().nullable(),
      soundId: z.string().nullable(),
      soundTitle: z.string().optional(),
      soundStatus: z.string().optional(),
      durationSec: z.number().optional(),
    }),
  ),
})

export const ChannelStreamOverlaySchema = z.object({
  streamOverlayTitle: z.string().nullable(),
  streamOverlaySubtitle: z.string().nullable(),
  streamOverlayShowTitle: z.boolean(),
  streamOverlayTextColor: z.string().nullable(),
  streamOverlayScrimEnabled: z.boolean(),
  streamOverlayCoverUrl: z.string().nullable(),
  streamOverlayBackdropUrl: z.string().nullable(),
  streamOverlayVisualPreset: z.string(),
})

export const ChannelVisualViewSchema = z.object({ visualPreset: z.string() }).passthrough()

export const PendingEmailChangeSchema = z.object({
  pending: z
    .object({
      newEmail: z.string(),
      expiresAt: z.string(),
    })
    .nullable(),
})

export const NewsletterSendQueuedSchema = z.object({
  draftId: z.string(),
  queued: z.number().int(),
  audience: z.enum(['fans', 'all']),
})

export const RadioSubmissionCreatedSchema = z.object({
  batchId: z.string(),
  items: z.array(RadioSubmissionItemViewSchema),
})

export const RssFeedProxySchema = z.object({ xml: z.string() })

export const ReleaseVisualSchema = z.object({
  visualPreset: z.string(),
  colorSchemeJson: z.string().nullable(),
  paletteJson: z.string().nullable(),
  slideshowImages: z.array(z.string()),
  galleryMode: z.string(),
  galleryAudioReactive: z.boolean(),
})

export const SoundVisualSchema = z.object({
  visualPreset: z.string(),
  colorSchemeJson: z.string().nullable(),
})

export const SoundAccessSchema = z.object({
  accessMode: z.string(),
  purchaseTierId: z.string().nullable(),
})

export const JobStatusSchema = z.object({ status: z.string() })

export const VenueRowSchema = z
  .object({ id: z.string(), slug: z.string(), name: z.string() })
  .passthrough()

export const MyVenueListSchema = z.array(VenueRowSchema)

export const VenueBroadcastRowSchema = z.object({ id: z.string() }).passthrough()

export const EmailBounceAckSchema = z
  .object({ ok: z.literal(true), action: z.string() })
  .passthrough()
