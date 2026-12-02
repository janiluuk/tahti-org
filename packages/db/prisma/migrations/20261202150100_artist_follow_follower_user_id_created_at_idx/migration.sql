-- Following list (engagement/artist-follows.ts) pages by createdAt DESC per follower.
-- CONCURRENTLY cannot run in a transaction, and Prisma runs a multi-statement
-- file as one, so this migration holds exactly one statement.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "ArtistFollow_followerUserId_createdAt_idx" ON "engagement"."ArtistFollow"("followerUserId", "createdAt" DESC);
