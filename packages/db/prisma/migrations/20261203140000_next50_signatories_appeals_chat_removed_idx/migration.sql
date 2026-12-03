-- Next-50: association signatories, pattern-fraud appeals, ChatMessage.removedAt index.

ALTER TABLE "governance"."AssociationProfile" ADD COLUMN IF NOT EXISTS "signatories" TEXT;

CREATE TABLE IF NOT EXISTS "admin"."PatternFraudAppeal" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" "admin"."ContentReportStatus" NOT NULL DEFAULT 'OPEN',
    "resolvedById" TEXT,
    "resolutionNote" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PatternFraudAppeal_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "PatternFraudAppeal_artistId_createdAt_idx" ON "admin"."PatternFraudAppeal"("artistId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "PatternFraudAppeal_status_createdAt_idx" ON "admin"."PatternFraudAppeal"("status", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "PatternFraudAppeal_channelId_idx" ON "admin"."PatternFraudAppeal"("channelId");
CREATE INDEX IF NOT EXISTS "PatternFraudAppeal_resolvedById_idx" ON "admin"."PatternFraudAppeal"("resolvedById");

DO $$ BEGIN
  ALTER TABLE "admin"."PatternFraudAppeal"
    ADD CONSTRAINT "PatternFraudAppeal_artistId_fkey"
    FOREIGN KEY ("artistId") REFERENCES "core"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "admin"."PatternFraudAppeal"
    ADD CONSTRAINT "PatternFraudAppeal_channelId_fkey"
    FOREIGN KEY ("channelId") REFERENCES "channel"."Channel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "admin"."PatternFraudAppeal"
    ADD CONSTRAINT "PatternFraudAppeal_resolvedById_fkey"
    FOREIGN KEY ("resolvedById") REFERENCES "core"."User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS "ChatMessage_removedAt_idx" ON "chat"."ChatMessage"("removedAt");
