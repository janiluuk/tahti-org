-- SPDX-License-Identifier: AGPL-3.0-or-later
-- Sound id behind the rotation now-playing fields, so "Next:" and the admin
-- rotation list match the on-air entry by id instead of by title.

ALTER TABLE "channel"."Channel" ADD COLUMN "nowPlayingSoundId" TEXT;
