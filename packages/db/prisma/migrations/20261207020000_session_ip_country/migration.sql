-- SPDX-License-Identifier: AGPL-3.0-or-later
-- Sign-in IP + country on Session for Settings → Devices.

ALTER TABLE "core"."Session" ADD COLUMN "ipAddress" TEXT;
ALTER TABLE "core"."Session" ADD COLUMN "countryCode" TEXT;
