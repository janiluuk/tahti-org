// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { PrismaClient, type Prisma } from '@prisma/client'

const globalForPrisma = globalThis as unknown as { prisma: PrismaClient }

/** Queries at or above this duration are logged as `slow_query`; 0 disables. */
const slowQueryMs = parseInt(process.env.PRISMA_SLOW_QUERY_MS ?? '200', 10)

function createPrismaClient(): PrismaClient {
  if (process.env.NODE_ENV === 'development') {
    return new PrismaClient({ log: ['query', 'error', 'warn'] })
  }
  if (!(slowQueryMs > 0)) return new PrismaClient({ log: ['error'] })

  const client = new PrismaClient({
    log: [{ emit: 'event', level: 'query' }, 'error'],
  })
  client.$on('query', (e: Prisma.QueryEvent) => {
    if (e.duration < slowQueryMs) return
    // Params are deliberately omitted: they can carry user data.
    console.warn(
      JSON.stringify({
        event: 'slow_query',
        durationMs: e.duration,
        query: e.query.slice(0, 1000),
      }),
    )
  })
  return client as unknown as PrismaClient
}

export const prisma = globalForPrisma.prisma ?? createPrismaClient()

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma
}

export * from '@prisma/client'
export { ensureInitialVersion, syncActiveVersionToItem } from './sound-versions.js'
export { linkLineupToArtists, type EventLineupEntry } from './event-lineup.js'
export {
  absoluteArtworkUrl,
  assignPresetCovers,
  enabledArtworkPresetUrls,
  pickArtworkUrl,
  presetCoverFor,
} from './artwork-presets.js'
export {
  ensureInitialReleaseTrackVersion,
  syncActiveVersionToTrack,
} from './release-track-versions.js'
export {
  notifyFollowersOfNewPost,
  notifyVenueOwnerOfShow,
  notifyFollowersOfNewTrack,
  notifyFollowersOfNewRelease,
  notifyFollowersOfLiveChannel,
  notifyOfCanceledVenueShow,
  notifyFollowersOfNewEvent,
  notifyArtistOfNewFollower,
  notifyArtistOfNewLike,
  notifyVenueOwnerOfVerification,
  notifyArtistOfNewComment,
  notifyArtistOfNewRepost,
  notifyArtistOfSelectsPick,
  notifyArtistStreamingCopyReady,
  notifyArtistOfBoardTrackEdit,
  notifyPlaylistOfNewTrack,
  notifyUserOfNewMessage,
  notifyUsersOfChatMention,
  notifyOwnerOfRadioInclusion,
  notifyArtistOfRadioSubmissionAccepted,
  notifyArtistOfRadioSubmissionRejected,
  notifyUserThemeUnderReview,
  notifyUserThemeApproved,
  notifySubmitterOfStationReview,
  notifyUserThemeRejected,
  notifyUserAdminTest,
  notifyBoardOfMissedLiveShow,
  notifyUserOfAccountRestriction,
  notifyBoardOfSupportTicket,
  notifyBoardOfContentReport,
  notifyFeatureRequestFollowers,
  notifyUserOfBoardAccountChange,
  notifyOwnerOfForcedOffline,
  processScheduledPostNotifications,
} from './notifications.js'
export {
  resolveNotificationLocale,
  themeUnderReviewCopy,
  groupJoinRequestedCopy,
  groupJoinResolvedCopy,
  groupSubmissionReceivedCopy,
  groupSubmissionResolvedCopy,
  groupMemberRemovedCopy,
  groupRoleChangedCopy,
  groupDeletedCopy,
  patternFraudFlaggedCopy,
  patternFraudAppealFiledCopy,
  patternFraudAppealResolvedCopy,
  contentReportResolvedCopy,
  type NotificationLocale,
} from './notification-copy.js'
export { closeStaleListenSessions } from './listen-sessions.js'
export {
  encryptIntegrationFields,
  decryptIntegrationFields,
  getUserIntegrationCredential,
  upsertUserIntegrationCredential,
  removeUserIntegrationCredential,
} from './integration-credentials.js'
export {
  generateForSeries,
  syncNextBroadcast,
  getActiveRestriction,
  restrictionErrorMessage,
  type RecurringSeriesInput,
  type ActiveRestriction,
} from './live-show-recurrence.js'
export { soundDefaultsFromOwner, soundOwnerDefaults } from './sound-owner-defaults.js'
export {
  notifyFollowersOfListeningParty,
  notifyListeningPartyChanged,
  notifyListeningPartyStarting,
  type ListeningPartyRef,
} from './listening-party-notices.js'
export type { SoundOwnerDefaults } from './sound-owner-defaults.js'
export { actorDisplayName } from './display-name.js'
export { availableUserWhere } from './available-user.js'
export { notPrivateLiveChannelWhere, privateLiveBroadcastSelect } from './private-broadcast.js'
export {
  playableRotationChannelWhere,
  playableRotationSoundWhere,
  filterRotationReady,
  rotationReadiness,
  type RotationReadiness,
} from './playable-rotation.js'
export { notifyJobOutcome, type JobOutcome } from './job-notices.js'
export { aiDjStationPool, AI_DJ_PLATFORM_STATION_SLUGS, type AiDjPoolTrack } from './ai-dj-pool.js'
export {
  activeSlot,
  helsinkiWeekMinute,
  isValidSlot,
  upcomingSlots,
  RADIO_SHOW_TIME_ZONE,
  type RadioShowSlotTime,
} from './radio-show-schedule.js'
export {
  activeRadioShow,
  radioShowPlaybackRows,
  radioShowRuleWhere,
  type ActiveRadioShow,
  type RadioShowRules,
  type RadioShowPlaybackRow,
} from './radio-shows.js'
export {
  activeListeningPartyPlayout,
  type ListeningPartyPlayout,
} from './listening-party-playout.js'
export { recordInternetRadioPlay } from './internet-radio-history.js'
export {
  quarantineUnplayableSound,
  reconcileSoundPlayback,
  soundPlaybackKeys,
  UNPLAYABLE_HOURLY_LIMIT,
  type QuarantineResult,
  type ReconcileSoundPlaybackResult,
} from './unplayable-sounds.js'
