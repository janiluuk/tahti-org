// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

/** Channel slug for the always-on curated rotation (seeded via apps/api/scripts/seed-tahti-selects-content.ts). */
export const TAHTI_SELECTS_SLUG = 'tahti-selects'

/** Usernames kept out of public rankings (charts / top-lists / loved) and Tahti Selects. */
export const PUBLIC_RANKING_EXCLUDED_USERNAMES = ['yaniho'] as const

/** Same list as {@link PUBLIC_RANKING_EXCLUDED_USERNAMES} — Selects stays in sync with charts. */
export const TAHTI_SELECTS_EXCLUDED_USERNAMES = PUBLIC_RANKING_EXCLUDED_USERNAMES
