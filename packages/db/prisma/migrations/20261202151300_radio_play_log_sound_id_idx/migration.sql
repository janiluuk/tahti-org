-- Sound delete sets RadioPlayLog.soundId to NULL.
-- CONCURRENTLY cannot run in a transaction, and Prisma runs a multi-statement
-- file as one, so this migration holds exactly one statement.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "RadioPlayLog_soundId_idx" ON "channel"."RadioPlayLog"("soundId");
