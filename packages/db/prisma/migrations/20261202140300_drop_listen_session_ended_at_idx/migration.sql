-- Replaced by the partial ListenSession_open_lastSeenAt_idx.
-- CONCURRENTLY cannot run in a transaction, and Prisma runs a multi-statement
-- file as one, so this migration holds exactly one statement.
DROP INDEX CONCURRENTLY IF EXISTS "engagement"."ListenSession_endedAt_idx";
