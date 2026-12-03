-- /metrics registrations-today gauge (lib/platform-metrics.ts).
-- CONCURRENTLY cannot run in a transaction, and Prisma runs a multi-statement
-- file as one, so this migration holds exactly one statement.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "User_createdAt_idx" ON "core"."User"("createdAt");
