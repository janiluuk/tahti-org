-- Track reactions (reactions/track.ts) read the first 500 by createdAt per sound.
-- CONCURRENTLY cannot run in a transaction, and Prisma runs a multi-statement
-- file as one, so this migration holds exactly one statement.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "TrackReaction_soundId_createdAt_idx" ON "engagement"."TrackReaction"("soundId", "createdAt");
