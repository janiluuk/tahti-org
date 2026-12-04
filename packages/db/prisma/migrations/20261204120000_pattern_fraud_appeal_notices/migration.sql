-- SPDX-License-Identifier: AGPL-3.0-or-later
-- Tell the board when an artist appeals a pattern-fraud flag, and the artist
-- when the board decides.

ALTER TYPE "core"."NotificationType" ADD VALUE 'PATTERN_FRAUD_APPEAL_FILED';
ALTER TYPE "core"."NotificationType" ADD VALUE 'PATTERN_FRAUD_APPEAL_RESOLVED';
