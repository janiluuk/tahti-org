-- User delete reaches CollectionItem by addedByUserId.
-- CONCURRENTLY cannot run in a transaction, and Prisma runs a multi-statement
-- file as one, so this migration holds exactly one statement.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "CollectionItem_addedByUserId_idx" ON "media"."CollectionItem"("addedByUserId");
