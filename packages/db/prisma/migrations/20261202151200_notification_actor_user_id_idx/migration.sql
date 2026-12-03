-- User delete sets Notification.actorUserId to NULL.
-- CONCURRENTLY cannot run in a transaction, and Prisma runs a multi-statement
-- file as one, so this migration holds exactly one statement.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Notification_actorUserId_idx" ON "core"."Notification"("actorUserId");
