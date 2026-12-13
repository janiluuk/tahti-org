// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyInstance } from 'fastify'
import newsletterPublicRoutes from '../routes/newsletter/public.js'
import newsletterMeRoutes from '../routes/newsletter/me.js'
import mentionRoutes from '../routes/me/mentions.js'
import radioRoutes from '../routes/radio/index.js'
import radioShowsRoute from '../routes/radio/shows.js'
import venueRoutes from '../routes/venues/venues.js'
import eventParticipantRoutes from '../routes/me/event-participants.js'
import eventShareRoutes from '../routes/me/event-shares.js'
import meEventRoutes from '../routes/me/events.js'
import channelEventsRoute from '../routes/channels/events.js'
import eventCalendarRoutes from '../routes/channels/event-calendar.js'
import upcomingEventsRoute from '../routes/channels/upcoming-events.js'
import channelScheduleRoute from '../routes/channels/schedule.js'
import mePostRoutes from '../routes/me/posts.js'
import channelPostsRoute from '../routes/channels/posts.js'
import communityStoriesRoute from '../routes/community/stories.js'
import communityStoryDetailRoute from '../routes/community/story-detail.js'
import meNotificationRoutes from '../routes/me/notifications.js'
import meNotificationDismissRoutes from '../routes/me/notifications-dismiss.js'
import meNotificationCountRoutes from '../routes/me/notifications-counts.js'
import meFeedRoutes from '../routes/me/feed.js'
import meChannelMemberRoutes from '../routes/me/channel-members.js'
import channelMembersRoute from '../routes/channels/members.js'
import meTrackInsightsRoutes from '../routes/me/track-insights.js'
import meMessagesRoutes from '../routes/me/messages.js'
import meBlocksRoutes from '../routes/me/blocks.js'
import mePasswordRoutes from '../routes/me/password.js'
import meEmailChangeRoutes from '../routes/me/email-change.js'
import meRestrictionsRoutes from '../routes/me/restrictions.js'
import meEmbedRoutes from '../routes/me/embeds.js'
import meRssFeedRoutes from '../routes/me/rss-feed.js'
import channelEmbedsRoute from '../routes/channels/embeds.js'
import embedThumbnailRoutes from '../routes/embeds/thumbnail.js'

export async function registerCommunityRoutes(fastify: FastifyInstance): Promise<void> {
  await fastify.register(newsletterPublicRoutes)
  await fastify.register(newsletterMeRoutes)
  await fastify.register(mentionRoutes)
  await fastify.register(radioRoutes)
  await fastify.register(radioShowsRoute)
  await fastify.register(venueRoutes)
  await fastify.register(meEventRoutes)
  await fastify.register(eventParticipantRoutes)
  await fastify.register(eventShareRoutes)
  await fastify.register(channelEventsRoute)
  await fastify.register(upcomingEventsRoute)
  await fastify.register(eventCalendarRoutes)
  await fastify.register(channelScheduleRoute)
  await fastify.register(mePostRoutes)
  await fastify.register(channelPostsRoute)
  await fastify.register(communityStoriesRoute)
  await fastify.register(communityStoryDetailRoute)
  await fastify.register(meNotificationRoutes)
  await fastify.register(meNotificationDismissRoutes)
  await fastify.register(meNotificationCountRoutes)
  await fastify.register(meFeedRoutes)
  await fastify.register(meChannelMemberRoutes)
  await fastify.register(channelMembersRoute)
  await fastify.register(meTrackInsightsRoutes)
  await fastify.register(meMessagesRoutes)
  await fastify.register(meBlocksRoutes)
  await fastify.register(mePasswordRoutes)
  await fastify.register(meEmailChangeRoutes)
  await fastify.register(meRestrictionsRoutes)
  await fastify.register(meEmbedRoutes)
  await fastify.register(meRssFeedRoutes)
  await fastify.register(channelEmbedsRoute)
  await fastify.register(embedThumbnailRoutes)
}
