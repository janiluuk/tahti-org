// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

// Single entry point for the e2e seed scenarios in ./e2e-seed. Run with no
// arguments or --list for the scenario table.

import { runScenarioCli, usage } from './e2e-seed/index.js'

const argv = process.argv.slice(2)
const [first = ''] = argv

if (first.startsWith('--scenario=')) {
  await runScenarioCli(first.slice('--scenario='.length), argv.slice(1))
} else if (first === '--scenario') {
  await runScenarioCli(argv[1] ?? '', argv.slice(2))
} else if (first === '' || first.startsWith('-')) {
  console.log(usage())
} else {
  await runScenarioCli(first, argv.slice(1))
}
