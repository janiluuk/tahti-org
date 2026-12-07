ALTER TABLE "engagement"."Comment" ADD COLUMN "parentId" TEXT;
ALTER TABLE "engagement"."Comment" ADD COLUMN "isQuestion" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "Comment_parentId_idx" ON "engagement"."Comment"("parentId");
ALTER TABLE "engagement"."Comment" ADD CONSTRAINT "Comment_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "engagement"."Comment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "core"."User" ADD COLUMN "commentsInboxSeenAt" TIMESTAMP(3);
