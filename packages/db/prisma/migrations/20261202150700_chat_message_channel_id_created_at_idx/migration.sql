-- Moderator message list (me/moderate-messages.ts) orders a channel by createdAt DESC
-- without a fanOnly filter. ChatMessage_channelId_fanOnly_createdAt_idx stays for
-- the public and fan history reads, which filter on fanOnly.
-- CONCURRENTLY cannot run in a transaction, and Prisma runs a multi-statement
-- file as one, so this migration holds exactly one statement.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "ChatMessage_channelId_createdAt_idx" ON "chat"."ChatMessage"("channelId", "createdAt" DESC);
