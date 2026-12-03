// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'
import { MotionTallySourceSchema } from './responses/governance.js'

export const MotionChoiceSchema = z.enum(['YES', 'NO', 'ABSTAIN'])
export type MotionChoice = z.infer<typeof MotionChoiceSchema>

export const CreateMotionSchema = z
  .object({
    title: z.string().trim().min(1, 'title is required').max(200),
    description: z.string().trim().min(1, 'description is required').max(10_000),
    openAt: z.coerce.date(),
    closeAt: z.coerce.date(),
    advisory: z.boolean().optional(),
  })
  .refine((d) => d.closeAt > d.openAt, {
    message: 'closeAt must be after openAt',
    path: ['closeAt'],
  })

export type CreateMotionInput = z.infer<typeof CreateMotionSchema>

export const PatchMotionSchema = z.object({
  state: z.enum(['OPEN', 'CLOSED']).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().min(1).max(10_000).optional(),
  /** Voting window adjustment — DRAFT-only, same gate as title/description
   * (see PATCH /api/v1/governance/motions/:id). openAt isn't patchable
   * here: it's fixed at creation, and a draft hasn't opened yet. */
  closeAt: z.coerce.date().optional(),
})

export type PatchMotionInput = z.infer<typeof PatchMotionSchema>

/** PUT /api/v1/governance/motions/:id/meeting — null removes the link. */
export const LinkMotionMeetingSchema = z.object({
  meetingId: z.string().trim().min(1).max(64).nullable(),
})

/** PUT /api/v1/governance/motions/:id/agenda-item — null unlinks the item and
 * keeps the meeting. */
export const LinkMotionAgendaItemSchema = z.object({
  agendaItemId: z.string().trim().min(1).max(64).nullable(),
})

/** A proposer's edit of their own draft (PUT /api/v1/governance/motions/:id/draft). */
export const EditMotionDraftSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().min(1).max(10_000).optional(),
  })
  .refine((d) => d.title !== undefined || d.description !== undefined, {
    message: 'Nothing to update',
  })

export const VoteMotionSchema = z.object({
  choice: z.preprocess((v) => (typeof v === 'string' ? v.toUpperCase() : v), MotionChoiceSchema),
})

export const MOTION_LIST_STATES = ['DRAFT', 'OPEN', 'CLOSED'] as const

export const MotionListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(100),
  cursor: z.string().trim().max(256).optional(),
  state: z.string().trim().max(64).optional(),
})

export type VoteMotionInput = z.infer<typeof VoteMotionSchema>

export const PostMotionCommentSchema = z.object({
  body: z.string().trim().min(1, 'comment is required').max(2000),
})

export type PostMotionCommentInput = z.infer<typeof PostMotionCommentSchema>

export const TransparencyMotionItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  closedAt: z.coerce.date(),
  proposer: z.string(),
  voteFor: z.number().int(),
  voteAgainst: z.number().int(),
  voteAbstain: z.number().int(),
  // Where the numbers come from: the result certificate fixed at closing, the
  // board's latest correction to it, or (for motions closed before
  // certificates existed) the vote rows as they are now.
  tallySource: MotionTallySourceSchema,
})

export const TransparencyMotionListSchema = z.array(TransparencyMotionItemSchema)

export const GovernanceMeetingTypeSchema = z.enum(['GENERAL', 'EXTRAORDINARY_GENERAL', 'BOARD'])
export const GovernanceMeetingStateSchema = z.enum([
  'DRAFT',
  'SCHEDULED',
  'HELD',
  'MINUTES_DRAFT',
  'APPROVED',
  'CANCELLED',
])
export const GovernanceDocumentTypeSchema = z.enum([
  'BYLAWS',
  'POLICY',
  'MEETING_NOTICE',
  'MINUTES',
  'ANNUAL_REPORT',
  'FINANCIAL_STATEMENT',
  'AUDIT_REPORT',
  'OTHER',
])

function emptyToNull(value: unknown): unknown {
  if (typeof value === 'string' && value.trim() === '') return null
  return value
}

const OptionalPersonNameSchema = z.preprocess(
  emptyToNull,
  z.string().trim().max(200).nullable().optional(),
)

const OptionalDateSchema = z.preprocess(emptyToNull, z.coerce.date().nullable().optional())

export const CreateGovernanceMeetingSchema = z.object({
  title: z.string().trim().min(1).max(200),
  type: GovernanceMeetingTypeSchema,
  scheduledAt: z.coerce.date().optional(),
  location: z.string().trim().max(300).optional(),
  remoteUrl: z.string().url().max(1000).optional(),
  noticeAt: z.coerce.date().optional(),
  eligibleMemberCount: z.number().int().nonnegative().optional(),
  quorumRequired: z.number().int().positive().optional(),
  chairName: OptionalPersonNameSchema,
  secretaryName: OptionalPersonNameSchema,
  minutesSignedByName: OptionalPersonNameSchema,
  minutesSignedAt: OptionalDateSchema,
  agenda: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(300),
        description: z.string().max(5000).optional(),
      }),
    )
    .max(100)
    .optional(),
})

export const PatchGovernanceMeetingSchema = z.object({
  state: GovernanceMeetingStateSchema.optional(),
  scheduledAt: z.coerce.date().nullable().optional(),
  location: z.string().trim().max(300).nullable().optional(),
  remoteUrl: z.string().url().max(1000).nullable().optional(),
  noticeAt: z.coerce.date().nullable().optional(),
  eligibleMemberCount: z.number().int().nonnegative().nullable().optional(),
  quorumRequired: z.number().int().positive().nullable().optional(),
  chairName: OptionalPersonNameSchema,
  secretaryName: OptionalPersonNameSchema,
  minutesSignedByName: OptionalPersonNameSchema,
  minutesSignedAt: OptionalDateSchema,
  agenda: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(300),
        description: z.string().max(5000).optional(),
      }),
    )
    .max(100)
    .nullable()
    .optional(),
  minutesKey: z.string().trim().max(500).nullable().optional(),
  minutesApprovedAt: z.coerce.date().nullable().optional(),
  minutesRedacted: z.boolean().optional(),
  minutesPublishedAt: z.coerce.date().nullable().optional(),
})

// 10 MB — generous for a scanned/signed PDF, small enough to keep hosting
// cost and review-diff size trivial (mirrors ADDON_BUNDLE_MAX_BYTES's
// reasoning in dto/addons.ts).
export const GOVERNANCE_MINUTES_MAX_BYTES = 10 * 1024 * 1024

export const PrepareMinutesUploadSchema = z.object({
  contentType: z.string().trim().min(1).max(100),
  fileSizeBytes: z.number().int().min(1).max(GOVERNANCE_MINUTES_MAX_BYTES),
})
export type PrepareMinutesUploadInput = z.infer<typeof PrepareMinutesUploadSchema>

export const PrepareMinutesUploadResponseSchema = z.object({
  uploadUrl: z.string().url(),
  minutesKey: z.string(),
  expiresAt: z.string(),
})

export const CreateGovernanceDocumentSchema = z.object({
  title: z.string().trim().min(1).max(200),
  type: GovernanceDocumentTypeSchema,
  description: z.string().trim().max(5000).optional(),
  storageKey: z.string().trim().max(500).optional(),
  externalUrl: z.string().url().max(1000).optional(),
  version: z.number().int().positive().max(1000).optional(),
  effectiveAt: z.coerce.date().optional(),
  publishedAt: z.coerce.date().nullable().optional(),
  meetingId: z.string().cuid().nullable().optional(),
  /** Implies the item's meeting; a meetingId given with it must match. */
  agendaItemId: z.string().trim().min(1).max(64).optional(),
  /** The earlier version this one replaces (same type). When given, `version`
   * defaults to that document's version + 1. */
  supersedesId: z.string().trim().min(1).max(64).optional(),
})

export const GovernanceMeetingItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  type: GovernanceMeetingTypeSchema,
  state: GovernanceMeetingStateSchema,
  scheduledAt: z.coerce.date().nullable(),
  location: z.string().nullable(),
  remoteUrl: z.string().nullable(),
  noticeAt: z.coerce.date().nullable(),
  agenda: z.unknown().nullable(),
  minutesKey: z.string().nullable(),
  minutesUrl: z.string().nullable(),
  minutesApprovedAt: z.coerce.date().nullable(),
  minutesRedacted: z.boolean(),
  minutesPublishedAt: z.coerce.date().nullable(),
  // A meeting under a legal hold cannot be changed. The reason is shown to the
  // board only.
  legalHoldAt: z.coerce.date().nullable(),
  legalHoldReason: z.string().nullable(),
  eligibleMemberCount: z.number().int().nullable(),
  quorumRequired: z.number().int().nullable(),
  chairName: z.string().nullable(),
  secretaryName: z.string().nullable(),
  minutesSignedByName: z.string().nullable(),
  minutesSignedAt: z.coerce.date().nullable(),
  attendanceCount: z.number().int(),
  presentCount: z.number().int(),
  quorumMet: z.boolean().nullable(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
})

export const GovernanceMeetingListSchema = z.array(GovernanceMeetingItemSchema)

export const GovernanceAttendanceStatusSchema = z.enum(['PRESENT', 'ABSENT', 'EXCUSED'])
export const UpsertGovernanceAttendanceSchema = z.object({
  memberId: z.string().cuid().nullable().optional(),
  displayName: z.string().trim().min(1).max(200),
  status: GovernanceAttendanceStatusSchema,
})
export const GovernanceAttendanceItemSchema = z.object({
  id: z.string(),
  memberId: z.string().nullable(),
  displayName: z.string(),
  status: GovernanceAttendanceStatusSchema,
  recordedAt: z.coerce.date(),
})
export const GovernanceAttendanceListSchema = z.array(GovernanceAttendanceItemSchema)

export const CreateGovernanceConflictDeclarationSchema = z.object({
  memberId: z.string().cuid().nullable().optional(),
  displayName: z.string().trim().min(1).max(200),
  matter: z.string().trim().min(1).max(2000),
  // The agenda item the conflict concerns; it must be on the same meeting.
  agendaItemId: z.string().cuid().optional(),
  recused: z.boolean().optional(),
})
export const GovernanceConflictDeclarationItemSchema = z.object({
  id: z.string(),
  memberId: z.string().nullable(),
  displayName: z.string(),
  matter: z.string(),
  agendaItemId: z.string().nullable(),
  recused: z.boolean(),
  declaredAt: z.coerce.date(),
})
export const GovernanceConflictDeclarationListSchema = z.array(
  GovernanceConflictDeclarationItemSchema,
)

/** GET /api/v1/governance/meetings/:id/conflicts — the declarations as the
 * published minutes record them; empty until the minutes are published. */
export const MemberGovernanceConflictListSchema = z.array(
  GovernanceConflictDeclarationItemSchema.omit({ memberId: true }),
)

export const GovernanceNoticeDeliveryItemSchema = z.object({
  id: z.string(),
  memberId: z.string(),
  displayName: z.string().nullable(),
  email: z.string(),
  sentAt: z.coerce.date(),
  bouncedAt: z.coerce.date().nullable(),
})
export const GovernanceNoticeDeliveryListSchema = z.array(GovernanceNoticeDeliveryItemSchema)

export const GovernanceDocumentItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  type: GovernanceDocumentTypeSchema,
  description: z.string().nullable(),
  version: z.number().int(),
  effectiveAt: z.coerce.date().nullable(),
  publishedAt: z.coerce.date().nullable(),
  meetingId: z.string().nullable(),
  agendaItemId: z.string().nullable(),
  downloadUrl: z.string().nullable(),
  externalUrl: z.string().nullable(),
  // The version this document replaces, and the one that replaces it. In the
  // member list a successor counts only once it is published.
  supersedesId: z.string().nullable(),
  supersededById: z.string().nullable(),
  // Archived documents are left out of the member list; the board still sees them.
  archivedAt: z.coerce.date().nullable(),
  // A document under a legal hold cannot be edited or archived. The reason is
  // shown to the board only.
  legalHoldAt: z.coerce.date().nullable(),
  legalHoldReason: z.string().nullable(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
})

export const GovernanceDocumentListSchema = z.array(GovernanceDocumentItemSchema)

export const GovernanceCorrectionSubjectSchema = z.enum(['MEMBER_REGISTER', 'GOVERNANCE_RECORD'])
export const GovernanceCorrectionStateSchema = z.enum(['OPEN', 'ACCEPTED', 'REJECTED', 'WITHDRAWN'])

export const GovernanceCorrectionRecordKindSchema = z.enum([
  'MEETING',
  'DOCUMENT',
  'RESOLUTION',
  'MOTION',
  'ANNUAL_REPORT',
])

/** POST /api/v1/governance/corrections — a governance-record request can name
 * the record, one members can see: a resolution by its number, a yearly
 * report by its year, anything else by its id. */
export const CreateGovernanceCorrectionSchema = z
  .object({
    subject: GovernanceCorrectionSubjectSchema,
    details: z.string().trim().min(10, 'Say what is wrong and what it should be').max(5000),
    recordKind: GovernanceCorrectionRecordKindSchema.optional(),
    recordId: z.string().trim().min(1).max(64).optional(),
  })
  .refine((body) => (body.recordKind === undefined) === (body.recordId === undefined), {
    message: 'Name both the kind of record and its id',
    path: ['recordId'],
  })
  .refine((body) => !body.recordKind || body.subject === 'GOVERNANCE_RECORD', {
    message: 'Only a governance-record request names a record',
    path: ['recordKind'],
  })

export const GovernanceCorrectionItemSchema = z.object({
  id: z.string(),
  subject: GovernanceCorrectionSubjectSchema,
  details: z.string(),
  recordKind: GovernanceCorrectionRecordKindSchema.nullable(),
  recordId: z.string().nullable(),
  state: GovernanceCorrectionStateSchema,
  resolutionNote: z.string().nullable(),
  resolvedAt: z.coerce.date().nullable(),
  createdAt: z.coerce.date(),
})

export const GovernanceCorrectionListSchema = z.array(GovernanceCorrectionItemSchema)

/** PATCH /api/admin/governance/corrections/:id — the board's answer. */
export const ResolveGovernanceCorrectionSchema = z.object({
  state: z.enum(['ACCEPTED', 'REJECTED']),
  resolutionNote: z.string().trim().min(1, 'Tell the member what was decided').max(2000),
})

export const AdminGovernanceCorrectionItemSchema = GovernanceCorrectionItemSchema.extend({
  requester: z.object({
    displayName: z.string(),
    username: z.string(),
    memberNumber: z.number().int().nullable(),
  }),
})

export const AdminGovernanceCorrectionListSchema = z.array(AdminGovernanceCorrectionItemSchema)

export const GovernanceBoardRoleSchema = z.enum([
  'CHAIR',
  'VICE_CHAIR',
  'SECRETARY',
  'TREASURER',
  'MEMBER',
  'DEPUTY',
])

export const GovernanceBoardTermSchema = z.object({
  id: z.string(),
  userId: z.string().nullable(),
  displayName: z.string(),
  role: GovernanceBoardRoleSchema,
  termStart: z.coerce.date(),
  termEnd: z.coerce.date().nullable(),
  endReason: z.string().nullable(),
  meetingId: z.string().nullable(),
})

export const GovernanceBoardTermListSchema = z.array(GovernanceBoardTermSchema)

/** ?on=2025-06-01 — the board as it stood (or will stand) on that day. */
export const BoardOnDateQuerySchema = z.object({
  on: z.coerce
    .date()
    .refine((date) => !Number.isNaN(date.getTime()), 'Invalid date')
    .optional(),
})

/** GET /api/v1/governance/board — the board as it stands today (or on the
 * `on` date), chair first. */
export const CurrentBoardSchema = z.array(
  z.object({
    id: z.string(),
    role: GovernanceBoardRoleSchema,
    displayName: z.string(),
    // The member's profile, while the account exists.
    username: z.string().nullable(),
    termStart: z.coerce.date(),
    termEnd: z.coerce.date().nullable(),
  }),
)

/** POST /api/admin/governance/board-terms */
export const CreateGovernanceBoardTermSchema = z
  .object({
    userId: z.string().trim().min(1).max(64),
    role: GovernanceBoardRoleSchema,
    termStart: z.coerce.date(),
    termEnd: z.coerce.date().optional(),
    meetingId: z.string().cuid().optional(),
  })
  .refine((body) => !body.termEnd || body.termEnd > body.termStart, {
    message: 'The term must end after it starts',
    path: ['termEnd'],
  })

/** PATCH /api/admin/governance/board-terms/:id — end a term early. A term
 * can be ended or shortened, never extended: a longer term is a new election. */
export const EndGovernanceBoardTermSchema = z.object({
  termEnd: z.coerce.date(),
  endReason: z.string().trim().min(1).max(500).optional(),
})

export const GovernanceAuditorKindSchema = z.enum(['AUDITOR', 'OPERATIONS_INSPECTOR'])

export const GovernanceAuditorSchema = z.object({
  id: z.string(),
  kind: GovernanceAuditorKindSchema,
  deputy: z.boolean(),
  name: z.string(),
  firm: z.string().nullable(),
  termStart: z.coerce.date(),
  termEnd: z.coerce.date().nullable(),
  meetingId: z.string().nullable(),
})

export const GovernanceAuditorListSchema = z.array(GovernanceAuditorSchema)

/** POST /api/admin/governance/auditors */
export const CreateGovernanceAuditorSchema = z
  .object({
    kind: GovernanceAuditorKindSchema,
    deputy: z.boolean().optional(),
    name: z.string().trim().min(1).max(200),
    firm: z.string().trim().min(1).max(200).optional(),
    termStart: z.coerce.date(),
    termEnd: z.coerce.date().optional(),
    meetingId: z.string().cuid().optional(),
  })
  .refine((body) => !body.termEnd || body.termEnd > body.termStart, {
    message: 'The term must end after it starts',
    path: ['termEnd'],
  })

/** PATCH /api/admin/governance/auditors/:id — end (or shorten) a term. */
export const EndGovernanceAuditorTermSchema = z.object({
  termEnd: z.coerce.date(),
})

/** GET /api/v1/governance/association — the association's registered
 * identity and contacts. Every field is null until the board fills it in. */
export const AssociationProfileSchema = z.object({
  name: z.string().nullable(),
  businessId: z.string().nullable(),
  registerNumber: z.string().nullable(),
  domicile: z.string().nullable(),
  contactEmail: z.string().nullable(),
  postalAddress: z.string().nullable(),
  website: z.string().nullable(),
  signatories: z.string().nullable(),
  updatedAt: z.coerce.date().nullable(),
  // Auditors and operations inspectors whose term covers today.
  auditors: GovernanceAuditorListSchema,
})

/** PATCH /api/admin/governance/association — null clears a field. */
export const PatchAssociationProfileSchema = z
  .object({
    name: z.string().trim().min(1).max(200).nullable(),
    businessId: z
      .string()
      .trim()
      .regex(/^\d{7}-\d$/, 'Business ID must look like 1234567-8')
      .nullable(),
    registerNumber: z.string().trim().min(1).max(40).nullable(),
    domicile: z.string().trim().min(1).max(100).nullable(),
    contactEmail: z.string().trim().email().max(200).nullable(),
    postalAddress: z.string().trim().min(1).max(500).nullable(),
    website: z.string().trim().url().max(500).nullable(),
    signatories: z.string().trim().min(1).max(2000).nullable(),
  })
  .partial()
  .refine((body) => Object.keys(body).length > 0, 'Nothing to change')

/** PUT /api/admin/governance/meetings/:id/legal-hold */
export const GovernanceMeetingLegalHoldSchema = z.object({
  reason: z.string().trim().min(1).max(500),
})

/** PUT /api/admin/governance/documents/:id/legal-hold */
export const GovernanceDocumentLegalHoldSchema = z.object({
  reason: z.string().trim().min(1).max(500),
})

/** PATCH /api/admin/governance/documents/:id — archive/restore and edit the
 * document's own fields. The type, version and file stay: a changed file is a
 * new version. */
export const PatchGovernanceDocumentSchema = z
  .object({
    archived: z.boolean(),
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().max(5000).nullable(),
    externalUrl: z.string().url().max(1000).nullable(),
    effectiveAt: z.coerce.date().nullable(),
    publishedAt: z.coerce.date().nullable(),
    meetingId: z.string().cuid().nullable(),
    agendaItemId: z.string().trim().min(1).max(64).nullable(),
  })
  .partial()
  .refine((body) => Object.keys(body).length > 0, 'Nothing to change')
