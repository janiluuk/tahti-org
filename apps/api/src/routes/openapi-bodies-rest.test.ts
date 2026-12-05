// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findUndocumentedZodBodies } from '../../lib/openapi-route-gaps.js'

const SCHEMAS = [
  'PatchAddonInstallSchema',
  'RejectAddonSchema',
  'BroadcastFingerprintSegmentBodySchema',
  'DiscordBotHeartbeatSchema',
  'IcecastConnectSchema',
  'IcecastDisconnectSchema',
  'ItemReadyWebhookSchema',
  'RadioFeaturedPatchSchema',
  'RtmpWebhookBodySchema',
  'NewsletterDraftSchema',
  'NewsletterSubscribeSchema',
  'TrackReactionCreateSchema',
  'ImageFromUrlSchema',
  'ReleaseArtworkCompleteSchema',
  'ReleaseArtworkPrepareSchema',
  'CreateReleaseSchema',
  'PatchReleaseSchema',
  'ReleaseImportBodySchema',
  'ReleaseVisualPatchSchema',
  'SmartLinkClickSchema',
  'ReorderReleaseTracksSchema',
  'ReleaseTrackStemCompleteSchema',
  'ReleaseTrackStemPrepareSchema',
  'ReleaseTrackVersionCompleteSchema',
  'ReleaseTrackVersionPrepareSchema',
  'ReleaseTrackCreditsPatchSchema',
  'ReleaseTrackInputSchema',
  'SubmitContentReportSchema',
  'MySupportTicketReplyBodySchema',
  'CreateVenueBroadcastSchema',
  'CreateVenueSchema',
  'PatchVenueBroadcastSchema',
  'PatchVenueSchema',
] as const

const FILES = [
  'apps/api/src/routes/admin/addons.ts',
  'apps/api/src/routes/internal/broadcast-fingerprint.ts',
  'apps/api/src/routes/internal/discord-bot.ts',
  'apps/api/src/routes/internal/icecast.ts',
  'apps/api/src/routes/internal/item-ready.ts',
  'apps/api/src/routes/internal/radio.ts',
  'apps/api/src/routes/internal/rtmp.ts',
  'apps/api/src/routes/newsletter/me.ts',
  'apps/api/src/routes/newsletter/public.ts',
  'apps/api/src/routes/reactions/track.ts',
  'apps/api/src/routes/releases/artwork.ts',
  'apps/api/src/routes/releases/me.ts',
  'apps/api/src/routes/releases/smartlink-click.ts',
  'apps/api/src/routes/releases/track-order.ts',
  'apps/api/src/routes/releases/track-stems.ts',
  'apps/api/src/routes/releases/track-versions.ts',
  'apps/api/src/routes/releases/tracks.ts',
  'apps/api/src/routes/reports/submit.ts',
  'apps/api/src/routes/support/my-tickets.ts',
  'apps/api/src/routes/venues/venues.ts',
]

describe('non-Studio OpenAPI request bodies', () => {
  it('passes those schemas to openApiBody in the route file', () => {
    const sources = new Map(
      FILES.map((file) => [
        file,
        readFileSync(resolve(import.meta.dirname, '../../../../..', file), 'utf8'),
      ]),
    )
    const missing = findUndocumentedZodBodies(sources).filter((row) =>
      (SCHEMAS as readonly string[]).includes(row.schema),
    )
    expect(missing).toEqual([])
  })
})
