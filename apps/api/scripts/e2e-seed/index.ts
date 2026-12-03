// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { prisma } from '@tahti/db'
import type { Scenario } from './shared.js'

interface ScenarioEntry {
  description: string
  usage: string
  // Lazy so reset-fresh, which only needs Prisma, doesn't load the
  // screenshots scenario's S3 client and app config.
  load: () => Promise<Scenario>
}

export const SCENARIOS: Record<string, ScenarioEntry> = {
  screenshots: {
    description: 'Screenshot / persona-journey accounts with populated lists and grids',
    usage: 'screenshots',
    load: () => import('./screenshots.js').then((m) => m.screenshots),
  },
  'reset-fresh': {
    description: 'Strip the fresh-artist account back to no channel / no releases',
    usage: 'reset-fresh',
    load: () => import('./reset-fresh.js').then((m) => m.resetFresh),
  },
}

export function usage(): string {
  const rows = Object.entries(SCENARIOS).flatMap(([name, s]) => [
    `  ${name.padEnd(16)} ${s.description}`,
    `  ${''.padEnd(16)} ${s.usage}`,
  ])
  return [
    'Usage (from apps/api, DATABASE_URL pointed at the target Postgres):',
    '  tsx scripts/seed-e2e.ts <scenario> [args...]',
    '  tsx scripts/seed-e2e.ts --scenario <name> [args...]',
    '  tsx scripts/seed-e2e.ts --scenario=<name> [args...]',
    '  tsx scripts/seed-e2e.ts --list',
    '',
    'Scenarios:',
    ...rows,
  ].join('\n')
}

/** Runs one scenario, then disconnects Prisma. The legacy `seed-e2e-*.ts`
 * entry points call this with their fixed scenario name. */
export async function runScenarioCli(name: string, args: string[]): Promise<void> {
  const entry = SCENARIOS[name]
  if (!entry) {
    console.error(`unknown scenario "${name}"\n\n${usage()}`)
    process.exitCode = 2
    return
  }
  try {
    const scenario = await entry.load()
    await scenario.run(args)
  } catch (err) {
    console.error(err)
    process.exitCode = 1
  } finally {
    await prisma.$disconnect()
  }
}
