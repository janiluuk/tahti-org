-- SPDX-License-Identifier: AGPL-3.0-or-later
-- The board hides or shows an imported event listing.

ALTER TYPE "governance"."AuditAction" ADD VALUE 'EVENT_LISTING_HIDDEN';
ALTER TYPE "governance"."AuditAction" ADD VALUE 'EVENT_LISTING_SHOWN';
