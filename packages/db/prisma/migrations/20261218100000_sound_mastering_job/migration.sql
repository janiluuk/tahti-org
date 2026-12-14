CREATE TABLE "channel"."SoundMasteringJob" (
    "id" TEXT NOT NULL,
    "soundId" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "referenceKey" TEXT NOT NULL,
    "referenceName" TEXT,
    "status" "channel"."StemJobStatus" NOT NULL DEFAULT 'PENDING',
    "outputKey" TEXT,
    "errorMessage" TEXT,
    "versionId" TEXT,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SoundMasteringJob_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SoundMasteringJob_soundId_createdAt_idx" ON "channel"."SoundMasteringJob"("soundId", "createdAt");

CREATE INDEX "SoundMasteringJob_expiresAt_idx" ON "channel"."SoundMasteringJob"("expiresAt");

ALTER TABLE "channel"."SoundMasteringJob" ADD CONSTRAINT "SoundMasteringJob_soundId_fkey" FOREIGN KEY ("soundId") REFERENCES "channel"."Sound"("id") ON DELETE CASCADE ON UPDATE CASCADE;
