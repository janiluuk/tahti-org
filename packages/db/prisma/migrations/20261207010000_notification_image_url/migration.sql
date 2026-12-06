-- SPDX-License-Identifier: AGPL-3.0-or-later
-- Cover art URL on in-app notifications (track / release thumbs in the inbox).

ALTER TABLE "core"."Notification" ADD COLUMN "imageUrl" TEXT;
