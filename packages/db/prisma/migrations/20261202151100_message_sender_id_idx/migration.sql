-- User delete cascades to Message by senderId.
-- CONCURRENTLY cannot run in a transaction, and Prisma runs a multi-statement
-- file as one, so this migration holds exactly one statement.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Message_senderId_idx" ON "engagement"."Message"("senderId");
