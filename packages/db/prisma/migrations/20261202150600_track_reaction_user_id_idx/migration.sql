-- First-LOVE check (reactions/track.ts) counts per sound + user, and User delete cascades here.
-- CONCURRENTLY cannot run in a transaction, and Prisma runs a multi-statement
-- file as one, so this migration holds exactly one statement.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "TrackReaction_userId_idx" ON "engagement"."TrackReaction"("userId");
