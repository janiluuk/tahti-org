// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'
import { containsEmailAddress } from '../display-name.js'

const httpUrl = (field: string) =>
  z
    .string()
    .trim()
    .max(500)
    .optional()
    .refine((v) => !v || /^https?:\/\//i.test(v), { message: `${field} must be an http(s) URL` })

export const ARTIST_EVENT_GALLERY_MAX_ITEMS = 30
export const ARTIST_EVENT_GALLERY_CAPTION_MAX = 300

export const ArtistEventGalleryItemSchema = z.object({
  url: z
    .string()
    .trim()
    .min(1, 'gallery url is required')
    .max(500)
    .refine((v) => /^https?:\/\//i.test(v), { message: 'gallery url must be an http(s) URL' }),
  caption: z
    .string()
    .trim()
    .max(ARTIST_EVENT_GALLERY_CAPTION_MAX, {
      message: `gallery caption must be at most ${ARTIST_EVENT_GALLERY_CAPTION_MAX} characters`,
    })
    .default(''),
})

export type ArtistEventGalleryItem = z.infer<typeof ArtistEventGalleryItemSchema>

export const ArtistEventGallerySchema = z
  .array(ArtistEventGalleryItemSchema)
  .max(ARTIST_EVENT_GALLERY_MAX_ITEMS, {
    message: `gallery can have at most ${ARTIST_EVENT_GALLERY_MAX_ITEMS} images`,
  })

/** Stored gallery JSON → view; anything malformed (legacy or hand-edited rows) reads as empty. */
export function parseArtistEventGallery(value: unknown): ArtistEventGalleryItem[] {
  if (!Array.isArray(value)) return []
  const items: ArtistEventGalleryItem[] = []
  for (const raw of value) {
    const item = ArtistEventGalleryItemSchema.safeParse(raw)
    if (item.success) items.push(item.data)
  }
  return items.slice(0, ARTIST_EVENT_GALLERY_MAX_ITEMS)
}

export const ARTIST_EVENT_LINEUP_MAX = 40

export const ArtistEventLineupItemSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'lineup name is required')
    .max(80)
    .refine((v) => !containsEmailAddress(v), {
      message: 'lineup name must not be an email address',
    }),
  url: z
    .string()
    .trim()
    .max(500)
    .nullable()
    .optional()
    .refine((v) => !v || /^https?:\/\//i.test(v), { message: 'lineup url must be an http(s) URL' }),
})

export const ArtistEventLineupSchema = z
  .array(ArtistEventLineupItemSchema)
  .max(ARTIST_EVENT_LINEUP_MAX, {
    message: `lineup can have at most ${ARTIST_EVENT_LINEUP_MAX} names`,
  })

export interface ArtistEventLineupView {
  name: string
  url: string | null
  username: string | null
}

/** Stored lineup JSON → view; malformed entries and email-like names are dropped. */
export function parseArtistEventLineup(value: unknown): ArtistEventLineupView[] {
  if (!Array.isArray(value)) return []
  const items: ArtistEventLineupView[] = []
  for (const raw of value) {
    const item = ArtistEventLineupItemSchema.safeParse(raw)
    if (!item.success) continue
    const username =
      raw && typeof raw === 'object' && typeof (raw as { username?: unknown }).username === 'string'
        ? (raw as { username: string }).username
        : null
    items.push({ name: item.data.name, url: item.data.url || null, username })
  }
  return items.slice(0, ARTIST_EVENT_LINEUP_MAX)
}

export function isIanaTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

export const ArtistEventVisibilitySchema = z.enum(['PUBLIC', 'FANS'])

const ArtistEventFieldsSchema = z.object({
  title: z.string().trim().min(1, 'title is required').max(160),
  description: z
    .string()
    .trim()
    .max(2000)
    .optional()
    .transform((s) => s || null),
  place: z.string().trim().min(1, 'place is required').max(160),
  location: z.string().trim().min(1, 'location is required').max(160),
  eventUrl: httpUrl('eventUrl'),
  ticketUrl: httpUrl('ticketUrl'),
  imageUrl: httpUrl('imageUrl'),
  gallery: ArtistEventGallerySchema.optional(),
  lineup: ArtistEventLineupSchema.optional(),
  startAt: z.string().datetime(),
  endAt: z.string().datetime().nullable().optional(),
  timezone: z
    .string()
    .trim()
    .max(64)
    .refine(isIanaTimeZone, { message: 'timezone must be an IANA time zone' })
    .nullable()
    .optional(),
  venueId: z.string().trim().min(1).max(64).nullable().optional(),
  visibility: ArtistEventVisibilitySchema.optional(),
})

const endsAfterStart = (body: { startAt?: string; endAt?: string | null }) =>
  !body.startAt || !body.endAt || new Date(body.endAt) > new Date(body.startAt)

export const ArtistEventStatusSchema = z.enum(['DRAFT', 'PUBLISHED', 'CANCELLED'])

export const EventShareTargetSchema = z.enum(['MASTODON', 'BLUESKY'])

const shareTo = z.array(EventShareTargetSchema).max(2).default([])

export const PublishArtistEventSchema = z.object({ shareTo }).default({ shareTo: [] })

export const CreateArtistEventSchema = ArtistEventFieldsSchema.extend({
  status: z.enum(['DRAFT', 'PUBLISHED']).default('PUBLISHED'),
  shareTo,
}).refine(endsAfterStart, { message: 'endAt must be after startAt', path: ['endAt'] })

export type CreateArtistEventInput = z.infer<typeof CreateArtistEventSchema>

export const UpdateArtistEventSchema = ArtistEventFieldsSchema.partial()
  .refine((body) => Object.values(body).some((v) => v !== undefined), {
    message: 'Nothing to update',
  })
  .refine(endsAfterStart, { message: 'endAt must be after startAt', path: ['endAt'] })

export type UpdateArtistEventInput = z.infer<typeof UpdateArtistEventSchema>

export const ArtistEventParticipantRoleSchema = z.enum(['PERFORMER', 'HOST', 'GUEST'])
export const ArtistEventParticipantStatusSchema = z.enum(['PENDING', 'ACCEPTED', 'DECLINED'])

export const ArtistEventParticipantSchema = z.object({
  username: z.string(),
  displayName: z.string(),
  avatarUrl: z.string().nullable(),
  channelSlug: z.string().nullable(),
  role: ArtistEventParticipantRoleSchema,
  status: ArtistEventParticipantStatusSchema,
})

export type ArtistEventParticipantView = z.infer<typeof ArtistEventParticipantSchema>

export const SetArtistEventParticipantsSchema = z.object({
  participants: z
    .array(
      z.object({
        username: z.string().trim().min(1).max(64),
        role: ArtistEventParticipantRoleSchema.default('PERFORMER'),
      }),
    )
    .max(20),
})

export const ArtistEventTicketStatusSchema = z.enum(['ON_SALE', 'SOLD_OUT', 'NOT_YET'])
export type ArtistEventTicketStatus = z.infer<typeof ArtistEventTicketStatusSchema>

export const ArtistEventSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  place: z.string(),
  location: z.string(),
  eventUrl: z.string().nullable(),
  ticketUrl: z.string().nullable(),
  imageUrl: z.string().nullable(),
  gallery: z.array(z.object({ url: z.string(), caption: z.string() })),
  startAt: z.string().datetime(),
  endAt: z.string().datetime().nullable(),
  timezone: z.string().nullable(),
  venue: z
    .object({ id: z.string(), slug: z.string(), name: z.string(), city: z.string() })
    .nullable(),
  visibility: ArtistEventVisibilitySchema,
  status: ArtistEventStatusSchema,
  publishedAt: z.string().datetime().nullable(),
  participants: z.array(ArtistEventParticipantSchema),
  /** Who plays; `username` links a name to its Tahti artist page. */
  lineup: z
    .array(
      z.object({ name: z.string(), url: z.string().nullable(), username: z.string().nullable() }),
    )
    .optional(),
  /** Outside directory a listing was imported from (e.g. "linkedevents-helsinki");
   * null for an event an artist posted. */
  importedFrom: z.string().nullable().optional(),
  /** Where to pin the event on a map: its own point, else its venue's. */
  position: z.object({ lat: z.number(), lng: z.number() }).nullable().optional(),
  /** Ticket sale state from the ticket seller, for imported listings. */
  ticketStatus: ArtistEventTicketStatusSchema.nullable().optional(),
  /** When ticket sales open, for NOT_YET. */
  ticketSaleStartsAt: z.string().datetime().nullable().optional(),
  /** Price text from the source (e.g. "22 €", "10/5€") when known. */
  priceText: z.string().nullable().optional(),
  /** Whether the source explicitly marks entry as free. */
  isFree: z.boolean().nullable().optional(),
})

export type ArtistEventView = z.infer<typeof ArtistEventSchema>

export const ArtistEventListSchema = z.array(ArtistEventSchema)

/** Public channel events list — upcoming soonest first, past newest first. */
export const ChannelEventsQuerySchema = z.object({
  scope: z.enum(['upcoming', 'past']).default('upcoming'),
  limit: z.coerce.number().int().min(1).max(50).default(20),
})

export type ChannelEventsQuery = z.infer<typeof ChannelEventsQuerySchema>

/** Which events a public list shows: everything, events artists posted, or
 * listings imported from the cities' event calendars. */
export const EventHostedFilterSchema = z.enum(['all', 'artists', 'listings']).default('all')
export type EventHostedFilter = z.infer<typeof EventHostedFilterSchema>

export const EventCalendarQuerySchema = z
  .object({
    from: z.string().datetime(),
    to: z.string().datetime(),
    artist: z.string().trim().min(1).max(64).optional(),
    hosted: EventHostedFilterSchema,
  })
  .refine((q) => new Date(q.to) > new Date(q.from), { message: 'to must be after from' })
  .refine((q) => new Date(q.to).getTime() - new Date(q.from).getTime() <= 92 * 86_400_000, {
    message: 'range is at most 92 days',
  })

export const UpcomingEventsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(12),
  hosted: EventHostedFilterSchema,
  cityEvents: z.enum(['include', 'exclude']).default('include'),
})

export const UpcomingEventSchema = ArtistEventSchema.extend({
  artistDisplayName: z.string(),
  artistUsername: z.string(),
  channelSlug: z.string().nullable(),
  avatarUrl: z.string().nullable(),
})

export type UpcomingEventView = z.infer<typeof UpcomingEventSchema>

export const UpcomingEventListSchema = z.array(UpcomingEventSchema)

export const ArtistEventIdParamSchema = z.object({
  id: z.string().trim().min(1).max(64),
})

export const ArtistEventInviteSchema = z.object({
  event: ArtistEventSchema,
  host: z.object({
    username: z.string(),
    displayName: z.string(),
    channelSlug: z.string().nullable(),
  }),
  role: ArtistEventParticipantRoleSchema,
  status: ArtistEventParticipantStatusSchema,
})

export const ArtistEventInviteListSchema = z.array(ArtistEventInviteSchema)

export const ArtistEventShareSchema = z.object({
  id: z.string(),
  platform: EventShareTargetSchema,
  state: z.enum(['PENDING', 'SENT', 'FAILED']),
  error: z.string().nullable(),
  createdAt: z.string().datetime(),
  sentAt: z.string().datetime().nullable(),
})

export const ArtistEventShareListSchema = z.array(ArtistEventShareSchema)

export const ArtistEventShareParamSchema = z.object({
  id: z.string().trim().min(1).max(64),
  postId: z.string().trim().min(1).max(64),
})
