// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as shared from '@tahti/shared'
import { openApiBody } from '@tahti/shared'
import { findUndocumentedZodBodies } from '../../lib/openapi-route-gaps.js'

const SCHEMAS = [
  'AddModeratorSchema',
  'ChatBanSchema',
  'MusicbrainzDefaultSchema',
  'PatchNotificationPreferencesSchema',
  'ChangePasswordSchema',
  'SetPasswordSchema',
  'CreatePatternFraudAppealSchema',
  'PressKitGallerySettingsPatchSchema',
  'PressKitImageCompleteSchema',
  'PressKitImagePatchSchema',
  'PressKitImagePrepareSchema',
  'AccountDeletionRequestSchema',
  'MetaStreamOptSchema',
  'ProfilePatchSchema',
  'ChannelProgrammePatchSchema',
  'ChannelProgrammePromoteSchema',
  'AutoPublishBroadcastPatchSchema',
  'CreateRadioSlotBookingSchema',
  'UpdateRadioSlotBookingSchema',
  'CreateRadioStationSuggestionSchema',
  'SubmitRadioTracksSchema',
  'AutoRecordEnabledPatchSchema',
  'CreateRtmpTargetSchema',
  'PatchRtmpTargetSchema',
  'InstagramSocialPatchSchema',
  'TwitterSocialPatchSchema',
  'BlueskyConnectSchema',
  'MastodonConnectSchema',
  'SocialManualPostSchema',
  'ImageFromUrlSchema',
  'ImageUploadCompleteSchema',
  'ImageUploadPrepareSchema',
  'ReorderSoundsSchema',
  'SoundEditListDraftPatchSchema',
  'SoundEditorPublishSchema',
  'SoundEditListRenderSchema',
  'SoundEditorCreateClipSchema',
  'RequestStemsSchema',
  'SuggestPlaylistBodySchema',
  'SoundVersionCompleteSchema',
  'SoundVersionPrepareSchema',
  'ArchiveItemAccessPatchSchema',
  'SoundVisualPatchSchema',
  'SoundcloudImportRequestSchema',
  'SpotifyLinkProfileRequestSchema',
  'CreateThemeSchema',
  'PatchThemeSchema',
  'TopListsOptOutPatchSchema',
  'TotpConfirmSchema',
  'TotpDisableSchema',
] as const

const FILES = [
  'apps/api/src/routes/me/moderators.ts',
  'apps/api/src/routes/me/musicbrainz.ts',
  'apps/api/src/routes/me/notification-preferences.ts',
  'apps/api/src/routes/me/password.ts',
  'apps/api/src/routes/me/pattern-fraud-appeals.ts',
  'apps/api/src/routes/me/press-kit-images.ts',
  'apps/api/src/routes/me/privacy.ts',
  'apps/api/src/routes/me/profile.ts',
  'apps/api/src/routes/me/programme.ts',
  'apps/api/src/routes/me/publish-settings.ts',
  'apps/api/src/routes/me/radio-slot-bookings.ts',
  'apps/api/src/routes/me/radio-station-suggestions.ts',
  'apps/api/src/routes/me/radio-submissions.ts',
  'apps/api/src/routes/me/recording-settings.ts',
  'apps/api/src/routes/me/rtmp-targets.ts',
  'apps/api/src/routes/me/social-instagram.ts',
  'apps/api/src/routes/me/social-twitter.ts',
  'apps/api/src/routes/me/social.ts',
  'apps/api/src/routes/me/sound-banner.ts',
  'apps/api/src/routes/me/sound-crud.ts',
  'apps/api/src/routes/me/sound-editor-draft.ts',
  'apps/api/src/routes/me/sound-editor-publish.ts',
  'apps/api/src/routes/me/sound-editor-render.ts',
  'apps/api/src/routes/me/sound-stems.ts',
  'apps/api/src/routes/me/sound-suggest-playlist.ts',
  'apps/api/src/routes/me/sound-versions.ts',
  'apps/api/src/routes/me/sound-visual-access.ts',
  'apps/api/src/routes/me/soundcloud.ts',
  'apps/api/src/routes/me/spotify-profile.ts',
  'apps/api/src/routes/me/themes.ts',
  'apps/api/src/routes/me/top-lists-settings.ts',
  'apps/api/src/routes/me/totp.ts',
]

describe('remaining Studio OpenAPI request bodies', () => {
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
