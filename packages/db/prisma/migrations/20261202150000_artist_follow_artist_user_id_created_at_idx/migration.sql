-- Follower list (engagement/artist-follows.ts) pages by createdAt DESC per artist.
-- CONCURRENTLY cannot run in a transaction, and Prisma runs a multi-statement
-- file as one, so this migration holds exactly one statement.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "ArtistFollow_artistUserId_createdAt_idx" ON "engagement"."ArtistFollow"("artistUserId", "createdAt" DESC);
