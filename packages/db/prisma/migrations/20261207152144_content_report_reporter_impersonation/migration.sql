-- AlterEnum
ALTER TYPE "admin"."ContentReportReason" ADD VALUE 'IMPERSONATION';

-- AlterTable
ALTER TABLE "admin"."ContentReport" ADD COLUMN     "reporterId" TEXT;

-- CreateIndex
CREATE INDEX "ContentReport_reporterId_createdAt_idx" ON "admin"."ContentReport"("reporterId", "createdAt" DESC);

-- AddForeignKey
ALTER TABLE "admin"."ContentReport" ADD CONSTRAINT "ContentReport_reporterId_fkey" FOREIGN KEY ("reporterId") REFERENCES "core"."User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
