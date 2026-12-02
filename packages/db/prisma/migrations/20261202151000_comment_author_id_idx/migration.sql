-- User delete cascades to Comment by authorId.
-- CONCURRENTLY cannot run in a transaction, and Prisma runs a multi-statement
-- file as one, so this migration holds exactly one statement.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Comment_authorId_idx" ON "engagement"."Comment"("authorId");
