-- The stale-session sweep (packages/db/src/listen-sessions.ts) only touches
-- open sessions: WHERE "endedAt" IS NULL AND "lastSeenAt" < $1. A partial
-- index on open sessions stays small and replaces ListenSession_endedAt_idx.
-- Raw SQL only: Prisma 5.22 @@index cannot express a partial (WHERE) index,
-- so it is not in schema.prisma. Prisma 5.22 skips partial indexes when diffing,
-- so `migrate dev` does not drop it; if a newer Prisma generates a DROP for it,
-- delete that line (docs/technical/db-audit-2026-11-22.md).
-- CONCURRENTLY cannot run in a transaction, and Prisma runs a multi-statement
-- file as one, so this migration holds exactly one statement.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "ListenSession_open_lastSeenAt_idx" ON "engagement"."ListenSession"("lastSeenAt") WHERE "endedAt" IS NULL;
