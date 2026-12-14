// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'
import { NotificationKindSchema } from './notification-kind.js'
import { ArtistPostCategorySchema } from './artist-post.js'

export const NotificationTypeSchema = z.enum([
  'NEW_POST',
  'VENUE_SHOW_BOOKED',
  'NEW_MESSAGE',
  'NEW_TRACK',
  'BACKGROUND_JOB_DONE',
  'BACKGROUND_JOB_FAILED',
  'NEW_FOLLOWER',
  'VENUE_SHOW_CANCELED',
  'NEW_LIKE',
  'NEW_REPOST',
  'TRACK_SHARED',
  'PLAYLIST_TRACK_ADDED',
  'VENUE_VERIFIED',
  'NEW_RELEASE',
  'MEMBERSHIP_ENDED',
  'CHAT_MENTION',
  'ADDON_REVIEWED',
  'RADIO_SUBMISSION_REJECTED',
  'RADIO_SUBMISSION_ACCEPTED',
  'THEME_UNDER_REVIEW',
  'THEME_APPROVED',
  'THEME_REJECTED',
  'RADIO_STATION_REVIEWED',
  'ADMIN_TEST',
  'MISSED_LIVE_SHOW_FLAGGED',
  'MOTION_OPENED',
  'ACCOUNT_RESTRICTED',
  'MOTION_RESULT',
  'MOTION_SECONDED',
  'MOTION_COMMENT',
  'CHANNEL_FORCED_OFFLINE',
  'CORRECTION_RESOLVED',
  'ELECTION_OPENED',
  'GREEN_ROOM_INVITE',
  'ELECTION_RESULT',
  'TRACK_EDITED_BY_BOARD',
  'MOTION_CIRCULATED',
  'DISCUSSION_REPLY',
  'DISCUSSION_MENTION',
  'DISCUSSION_OPENED',
  'DISCUSSION_CLOSED',
  'STREAMING_COPY_READY',
  'CHANNEL_LIVE',
  'TAHTI_SELECTS_PICK',
  'NEW_EVENT',
  'NEW_FAN_SUBSCRIBER',
  'NEW_PURCHASE',
  'TAHTI_RADIO_INCLUSION_CHANGED',
  'NEW_COMMENT',
  'PAYOUT_SENT',
  'FAN_SUB_PAYMENT_FAILED',
  'GRANT_AWARDED',
  'FAN_SUB_EXPIRED',
  'FAN_SUB_CANCELED',
  'SUPPORT_REPLY',
  'BOARD_ACCOUNT_CHANGE',
  'MODERATOR_ADDED',
  'SUPPORT_TICKET',
  'CONTENT_REMOVED_BY_BOARD',
  'CONTENT_REPORTED',
  'FEATURE_REQUEST_UPDATED',
  'GROUP_JOIN_REQUESTED',
  'GROUP_JOIN_RESOLVED',
  'GROUP_SUBMISSION_RECEIVED',
  'GROUP_SUBMISSION_RESOLVED',
  'GROUP_MEMBER_REMOVED',
  'GROUP_ROLE_CHANGED',
  'GROUP_DELETED',
  'LISTENING_PARTY_SCHEDULED',
  'LISTENING_PARTY_STARTING',
  'LISTENING_PARTY_CHANGED',
  'EVENT_TAGGED',
  'PATTERN_FRAUD_FLAGGED',
  'PATTERN_FRAUD_APPEAL_FILED',
  'PATTERN_FRAUD_APPEAL_RESOLVED',
  'CONTENT_REPORT_RESOLVED',
])

export const NotificationSchema = z.object({
  id: z.string(),
  type: NotificationTypeSchema,
  actor: z
    .object({
      username: z.string(),
      displayName: z.string(),
      avatarUrl: z.string().nullable(),
    })
    .nullable(),
  title: z.string(),
  body: z.string().nullable(),
  url: z.string().nullable(),
  /** Track / release cover when the notice is about one; null otherwise. */
  imageUrl: z.string().nullable(),
  readAt: z.string().datetime().nullable(),
  /** Surfaced in the dashboard's must-dismiss banner instead of the ordinary
   * bell — see StickyNotificationBanner. */
  sticky: z.boolean(),
  createdAt: z.string().datetime(),
})

export type NotificationView = z.infer<typeof NotificationSchema>

export const NotificationListSchema = z.object({
  notifications: z.array(NotificationSchema),
  unreadCount: z.number().int(),
  /** More notifications older than the last one returned; page with
   * `?before=<last id>`. Always false for `?stickyOnly=true`. */
  hasMore: z.boolean(),
})

export const NotificationListQuerySchema = z.object({
  stickyOnly: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
  before: z.string().min(1).max(64).optional(),
  kind: NotificationKindSchema.optional(),
})

export const NotificationClearQuerySchema = z.object({
  read: z.literal('true'),
})

export const NotificationClearResponseSchema = z.object({
  removed: z.number().int(),
})

// M40: /feed — recent activity from artists the current user follows.
const FeedArtistSchema = z.object({
  username: z.string(),
  displayName: z.string(),
  avatarUrl: z.string().nullable(),
})

export const FeedItemSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('post'),
    id: z.string(),
    date: z.string().datetime(),
    artist: FeedArtistSchema,
    title: z.string().nullable(),
    body: z.string(),
    images: z.array(z.string()),
    linkUrl: z.string().nullable(),
    linkLabel: z.string().nullable(),
    category: ArtistPostCategorySchema,
    url: z.string(),
  }),
  z.object({
    kind: z.literal('track'),
    id: z.string(),
    date: z.string().datetime(),
    artist: FeedArtistSchema,
    title: z.string(),
    bannerUrl: z.string().nullable(),
    audioUrl: z.string().nullable(),
    peaks: z.array(z.number()).nullable().optional(),
    gate: z
      .object({
        reason: z.enum(['SUBSCRIBERS_ONLY', 'PURCHASE']),
        tierId: z.string().optional(),
      })
      .nullable()
      .optional(),
    channelSlug: z.string(),
    liked: z.boolean(),
    likeCount: z.number().int(),
    url: z.string(),
  }),
  z.object({
    kind: z.literal('release'),
    id: z.string(),
    date: z.string().datetime(),
    artist: FeedArtistSchema,
    title: z.string(),
    releaseType: z.string(),
    artworkUrl: z.string().nullable(),
    /** Presigned 640 px copy of the artwork for cards. */
    artworkThumbUrl: z.string().nullable().optional(),
    url: z.string(),
  }),
  z.object({
    kind: z.literal('like'),
    id: z.string(),
    date: z.string().datetime(),
    artist: FeedArtistSchema,
    title: z.string(),
    bannerUrl: z.string().nullable(),
    audioUrl: z.string().nullable(),
    peaks: z.array(z.number()).nullable().optional(),
    channelSlug: z.string(),
    trackArtist: FeedArtistSchema,
    url: z.string(),
  }),
  z.object({
    kind: z.literal('repost'),
    /** `<reposter id>:<sound id>`; unique per repost. */
    id: z.string(),
    soundId: z.string(),
    /** When it was reposted. */
    date: z.string().datetime(),
    /** Who reposted it: an artist or a listener. */
    artist: FeedArtistSchema,
    title: z.string(),
    /** TRACK, DJ_SET, … */
    contentType: z.string(),
    bannerUrl: z.string().nullable(),
    audioUrl: z.string().nullable(),
    peaks: z.array(z.number()).nullable().optional(),
    gate: z
      .object({
        reason: z.enum(['SUBSCRIBERS_ONLY', 'PURCHASE']),
        tierId: z.string().optional(),
      })
      .nullable()
      .optional(),
    channelSlug: z.string(),
    /** Whose track it is. */
    trackArtist: FeedArtistSchema,
    liked: z.boolean(),
    likeCount: z.number().int(),
    url: z.string(),
  }),
])

export type FeedItem = z.infer<typeof FeedItemSchema>
export type RepostFeedItem = Extract<FeedItem, { kind: 'repost' }>

export const RECENT_REPOSTS_MAX = 50

export const RecentRepostsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(RECENT_REPOSTS_MAX).default(20),
})

export const RecentRepostsResponseSchema = z.object({
  items: z.array(FeedItemSchema),
})

export const MyFeedResponseSchema = z.object({
  items: z.array(FeedItemSchema),
  followingCount: z.number().int(),
})
