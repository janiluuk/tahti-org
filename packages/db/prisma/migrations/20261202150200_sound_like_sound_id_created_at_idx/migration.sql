-- Track audience likes tab (engagement/sound-audience.ts) pages by createdAt DESC.
-- CONCURRENTLY cannot run in a transaction, and Prisma runs a multi-statement
-- file as one, so this migration holds exactly one statement.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "SoundLike_soundId_createdAt_idx" ON "engagement"."SoundLike"("soundId", "createdAt" DESC);
