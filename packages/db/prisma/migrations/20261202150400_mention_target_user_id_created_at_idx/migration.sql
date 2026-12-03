-- Mention lists (profile/mentions.ts, me/mentions.ts) order by createdAt DESC per target.
-- CONCURRENTLY cannot run in a transaction, and Prisma runs a multi-statement
-- file as one, so this migration holds exactly one statement.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Mention_targetUserId_createdAt_idx" ON "core"."Mention"("targetUserId", "createdAt" DESC);
