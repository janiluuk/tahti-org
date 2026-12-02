-- SPDX-License-Identifier: AGPL-3.0-or-later
-- Failed editor-peaks backfills, so the daily sweep stops retrying a sound forever.

ALTER TABLE "channel"."Sound" ADD COLUMN "editorPeaksFailures" INTEGER NOT NULL DEFAULT 0;
