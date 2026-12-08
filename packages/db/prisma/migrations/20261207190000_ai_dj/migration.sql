-- AlterEnum
ALTER TYPE "core"."NotificationType" ADD VALUE 'CONTENT_REPORT_RESOLVED';

-- AlterEnum
ALTER TYPE "governance"."AuditAction" ADD VALUE 'AI_DJ_SETTINGS_UPDATE';
ALTER TYPE "governance"."AuditAction" ADD VALUE 'AI_DJ_SEGMENT_REVIEW';
ALTER TYPE "governance"."AuditAction" ADD VALUE 'AI_DJ_TEMPLATE_UPDATE';

-- CreateEnum
CREATE TYPE "channel"."AiDjSegmentKind" AS ENUM ('TRACK_INTRO', 'NEW_RELEASES', 'EVENTS', 'ARTIST_FACT', 'STATION_ID', 'REQUEST');

-- CreateEnum
CREATE TYPE "channel"."AiDjSegmentStatus" AS ENUM ('PENDING_REVIEW', 'APPROVED', 'REJECTED', 'FAILED');

-- CreateEnum
CREATE TYPE "channel"."SongRequestStatus" AS ENUM ('PENDING', 'SCHEDULED', 'PLAYED', 'DECLINED');

-- AlterTable
ALTER TABLE "channel"."Channel" ADD COLUMN "aiDjOptOut" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "channel"."AiDjSettings" (
    "id" TEXT NOT NULL DEFAULT 'global',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "chattiness" INTEGER NOT NULL DEFAULT 1,
    "stationSlugs" TEXT[] DEFAULT ARRAY['tahti-radio']::TEXT[],
    "languages" TEXT[] DEFAULT ARRAY['en']::TEXT[],
    "requireReview" BOOLEAN NOT NULL DEFAULT true,
    "requestsOpen" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiDjSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "channel"."AiDjSegment" (
    "id" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "kind" "channel"."AiDjSegmentKind" NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'en',
    "text" TEXT NOT NULL,
    "facts" JSONB NOT NULL,
    "status" "channel"."AiDjSegmentStatus" NOT NULL DEFAULT 'PENDING_REVIEW',
    "rejectReason" TEXT,
    "targetSoundId" TEXT,
    "requestId" TEXT,
    "audioKey" TEXT,
    "durationSec" INTEGER,
    "renderStatus" "channel"."AnnouncementRenderStatus",
    "renderError" TEXT,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiDjSegment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "channel"."AiDjPromptTemplate" (
    "kind" "channel"."AiDjSegmentKind" NOT NULL,
    "language" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "tone" TEXT,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiDjPromptTemplate_pkey" PRIMARY KEY ("kind","language")
);

-- CreateTable
CREATE TABLE "channel"."SongRequest" (
    "id" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "soundId" TEXT NOT NULL,
    "requesterId" TEXT,
    "requesterName" TEXT NOT NULL,
    "message" TEXT,
    "status" "channel"."SongRequestStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SongRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AiDjSegment_channelId_status_expiresAt_idx" ON "channel"."AiDjSegment"("channelId", "status", "expiresAt");

-- CreateIndex
CREATE INDEX "AiDjSegment_status_createdAt_idx" ON "channel"."AiDjSegment"("status", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "SongRequest_channelId_status_createdAt_idx" ON "channel"."SongRequest"("channelId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "SongRequest_requesterId_createdAt_idx" ON "channel"."SongRequest"("requesterId", "createdAt");
