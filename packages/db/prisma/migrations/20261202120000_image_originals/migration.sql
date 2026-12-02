-- SPDX-License-Identifier: AGPL-3.0-or-later
-- The full picked image behind a cropped upload, for re-cropping later.

CREATE TABLE "media"."ImageOriginal" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "imageKey" TEXT NOT NULL,
    "originalKey" TEXT NOT NULL,
    "cropX" INTEGER NOT NULL,
    "cropY" INTEGER NOT NULL,
    "cropWidth" INTEGER NOT NULL,
    "cropHeight" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImageOriginal_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ImageOriginal_imageKey_key" ON "media"."ImageOriginal"("imageKey");
CREATE INDEX "ImageOriginal_userId_idx" ON "media"."ImageOriginal"("userId");
CREATE INDEX "ImageOriginal_originalKey_idx" ON "media"."ImageOriginal"("originalKey");

ALTER TABLE "media"."ImageOriginal" ADD CONSTRAINT "ImageOriginal_userId_fkey" FOREIGN KEY ("userId") REFERENCES "core"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
