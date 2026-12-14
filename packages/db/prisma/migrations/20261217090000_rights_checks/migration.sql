-- CreateEnum
CREATE TYPE "channel"."RightsCheckSubject" AS ENUM ('SOUND', 'SOUND_VERSION', 'RELEASE_TRACK');

-- CreateEnum
CREATE TYPE "channel"."RightsCheckOutcome" AS ENUM ('CLEAN', 'MATCH', 'SIGNALS', 'UNCHECKED', 'ERROR');

-- CreateEnum
CREATE TYPE "channel"."SoundRightsState" AS ENUM ('UNCHECKED', 'CHECKING', 'CLEAR', 'HELD', 'CLEARED');

-- AlterEnum
ALTER TYPE "governance"."AuditAction" ADD VALUE 'RIGHTS_CHECK_CLEAR';

-- AlterTable
ALTER TABLE "channel"."Sound" ADD COLUMN     "rightsState" "channel"."SoundRightsState" NOT NULL DEFAULT 'UNCHECKED';

-- CreateTable
CREATE TABLE "channel"."RightsCheck" (
    "id" TEXT NOT NULL,
    "subjectType" "channel"."RightsCheckSubject" NOT NULL,
    "subjectId" TEXT NOT NULL,
    "soundId" TEXT,
    "ownerUserId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "contentType" TEXT,
    "provider" TEXT NOT NULL,
    "outcome" "channel"."RightsCheckOutcome" NOT NULL,
    "topScore" DOUBLE PRECISION,
    "matches" JSONB,
    "signals" JSONB,
    "fingerprint" TEXT,
    "durationSec" INTEGER,
    "blocking" BOOLEAN NOT NULL DEFAULT false,
    "clearedById" TEXT,
    "clearedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RightsCheck_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RightsCheck_subjectType_subjectId_createdAt_idx" ON "channel"."RightsCheck"("subjectType", "subjectId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "RightsCheck_outcome_createdAt_idx" ON "channel"."RightsCheck"("outcome", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "RightsCheck_ownerUserId_createdAt_idx" ON "channel"."RightsCheck"("ownerUserId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "RightsCheck_soundId_idx" ON "channel"."RightsCheck"("soundId");

-- AddForeignKey
ALTER TABLE "channel"."RightsCheck" ADD CONSTRAINT "RightsCheck_soundId_fkey" FOREIGN KEY ("soundId") REFERENCES "channel"."Sound"("id") ON DELETE CASCADE ON UPDATE CASCADE;

