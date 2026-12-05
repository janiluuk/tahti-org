// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as shared from '@tahti/shared'
import { openApiBody } from '@tahti/shared'
import { findUndocumentedZodBodies } from '../../lib/openapi-route-gaps.js'

const SCHEMAS = [
  'AnnouncementEditorRenderSchema',
  'AnnouncementVoiceSettingsSchema',
  'ApplyAnnouncementEditorSchema',
  'CompleteAnnouncementUploadSchema',
  'PatchAnnouncementClipSchema',
  'PrepareAnnouncementUploadSchema',
  'ProfileBackgroundClipSchema',
  'BlockUserSchema',
  'PatchBroadcastPreflightSchema',
  'ChannelBackdropUploadCompleteSchema',
  'ChannelBackdropUploadPrepareSchema',
  'CreateChannelBlockSchema',
  'PatchChannelBlockSchema',
  'ReorderChannelBlocksSchema',
  'ChannelSchedulePatchSchema',
  'CreateLiveShowEpisodeSchema',
  'CreateLiveShowSeriesSchema',
  'PatchLiveShowEpisodeSchema',
  'PatchLiveShowSeriesSchema',
  'ScheduleLiveShowSchema',
  'ChannelSlugUpdateSchema',
  'ChannelStreamOverlayPatchSchema',
  'ChannelVisualPresetSaveSchema',
  'ChannelVisualPatchSchema',
  'ChatAnnouncementSchema',
  'ChatBanSchema',
  'ChatSettingsPatchSchema',
  'CommentDefaultsPatchSchema',
  'CommentsEnabledPatchSchema',
  'ChangeEmailSchema',
  'ConfirmEmailChangeSchema',
  'CreateArtistEmbedSchema',
  'UpdateArtistEmbedSchema',
  'SetArtistEventParticipantsSchema',
  'CreateArtistEventSchema',
  'UpdateArtistEventSchema',
  'GoogleDriveImportRequestSchema',
  'PatchGreenRoomDefaultsSchema',
  'AddGreenRoomInviteSchema',
  'PatchGreenRoomSessionSchema',
  'ImageOriginalPrepareSchema',
  'ImageOriginalSaveSchema',
  'InstallIntegrationSchema',
  'AddInternetRadioStationSchema',
  'PatchInternetRadioStationSchema',
  'ImageUploadPrepareSchema',
  'UserMediaCompleteSchema',
  'MentionsEnabledSchema',
  'SendMessageSchema',
  'StartConversationSchema',
] as const

const FILES = [
  ...new Set([
    'apps/api/src/routes/me/announcements.ts',
    'apps/api/src/routes/me/announcements.ts',
    'apps/api/src/routes/me/announcements.ts',
    'apps/api/src/routes/me/announcements.ts',
    'apps/api/src/routes/me/announcements.ts',
    'apps/api/src/routes/me/announcements.ts',
    'apps/api/src/routes/me/announcements.ts',
    'apps/api/src/routes/me/blocks.ts',
    'apps/api/src/routes/me/broadcast-preflight.ts',
    'apps/api/src/routes/me/channel-backdrop.ts',
    'apps/api/src/routes/me/channel-backdrop.ts',
    'apps/api/src/routes/me/channel-blocks.ts',
    'apps/api/src/routes/me/channel-blocks.ts',
    'apps/api/src/routes/me/channel-blocks.ts',
    'apps/api/src/routes/me/channel-schedule.ts',
    'apps/api/src/routes/me/channel-schedule.ts',
    'apps/api/src/routes/me/channel-schedule.ts',
    'apps/api/src/routes/me/channel-schedule.ts',
    'apps/api/src/routes/me/channel-schedule.ts',
    'apps/api/src/routes/me/channel-schedule.ts',
    'apps/api/src/routes/me/channel-slug.ts',
    'apps/api/src/routes/me/channel-stream-overlay.ts',
    'apps/api/src/routes/me/channel-visual-presets.ts',
    'apps/api/src/routes/me/channel-visual.ts',
    'apps/api/src/routes/me/chat.ts',
    'apps/api/src/routes/me/chat.ts',
    'apps/api/src/routes/me/chat.ts',
    'apps/api/src/routes/me/comment-settings.ts',
    'apps/api/src/routes/me/comment-settings.ts',
    'apps/api/src/routes/me/email-change.ts',
    'apps/api/src/routes/me/email-change.ts',
    'apps/api/src/routes/me/embeds.ts',
    'apps/api/src/routes/me/embeds.ts',
    'apps/api/src/routes/me/event-participants.ts',
    'apps/api/src/routes/me/events.ts',
    'apps/api/src/routes/me/events.ts',
    'apps/api/src/routes/me/google-drive.ts',
    'apps/api/src/routes/me/green-room-defaults.ts',
    'apps/api/src/routes/me/green-room.ts',
    'apps/api/src/routes/me/green-room.ts',
    'apps/api/src/routes/me/image-originals.ts',
    'apps/api/src/routes/me/image-originals.ts',
    'apps/api/src/routes/me/integrations.ts',
    'apps/api/src/routes/me/internet-radio.ts',
    'apps/api/src/routes/me/internet-radio.ts',
    'apps/api/src/routes/me/media.ts',
    'apps/api/src/routes/me/media.ts',
    'apps/api/src/routes/me/mentions.ts',
    'apps/api/src/routes/me/messages.ts',
    'apps/api/src/routes/me/messages.ts',
  ]),
]

describe('Studio OpenAPI request bodies', () => {
  it('turns each Zod body into a JSON schema Fastify can publish', () => {
    const failures: string[] = []
    for (const name of SCHEMAS) {
      const schema = (shared as Record<string, unknown>)[name]
      if (!schema || typeof schema !== 'object') {
        failures.push(`${name} is not exported`)
        continue
      }
      try {
        const json = openApiBody(schema as never, name.replace(/Schema$/, ''))
        if (!json || typeof json !== 'object') failures.push(`${name} produced nothing`)
      } catch (error) {
        failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    expect(failures).toEqual([])
  })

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
