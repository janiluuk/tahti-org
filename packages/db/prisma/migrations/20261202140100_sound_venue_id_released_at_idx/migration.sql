-- Venue page recordings: WHERE venueId ORDER BY releasedAt DESC. Also serves
-- the ON DELETE SET NULL scan when a Venue is deleted.
-- CONCURRENTLY cannot run in a transaction, and Prisma runs a multi-statement
-- file as one, so this migration holds exactly one statement.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Sound_venueId_releasedAt_idx" ON "channel"."Sound"("venueId", "releasedAt" DESC);
