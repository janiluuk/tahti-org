ALTER TABLE "channel"."Sound" ADD COLUMN "unplayableAt" TIMESTAMP(3);
CREATE INDEX "Sound_unplayableAt_idx" ON "channel"."Sound"("unplayableAt");
