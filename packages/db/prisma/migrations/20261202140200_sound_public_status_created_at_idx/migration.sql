-- /api/v1/search/tracks pages public READY sounds by createdAt DESC. Plain
-- composite, not partial: Prisma binds enums as CAST($n::text AS ...), so the
-- planner cannot prove a WHERE "status" = 'READY' predicate.
-- CONCURRENTLY cannot run in a transaction, and Prisma runs a multi-statement
-- file as one, so this migration holds exactly one statement.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Sound_isPublic_status_createdAt_idx" ON "channel"."Sound"("isPublic", "status", "createdAt" DESC);
