-- /metrics active-users gauge (lib/platform-metrics.ts) counts distinct userId
-- with createdAt >= today.
-- CONCURRENTLY cannot run in a transaction, and Prisma runs a multi-statement
-- file as one, so this migration holds exactly one statement.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Session_createdAt_userId_idx" ON "core"."Session"("createdAt", "userId");
