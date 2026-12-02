// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

// Kept so existing journeys and docs keep working; same as
// `tsx scripts/seed-e2e.ts screenshots`.

import { runScenarioCli } from './e2e-seed/index.js'

await runScenarioCli('screenshots', process.argv.slice(2))
