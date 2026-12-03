-- Prefix of SoundRepost_soundId_createdAt_idx.
-- CONCURRENTLY cannot run in a transaction, and Prisma runs a multi-statement
-- file as one, so this migration holds exactly one statement.
DROP INDEX CONCURRENTLY IF EXISTS "engagement"."SoundRepost_soundId_idx";
