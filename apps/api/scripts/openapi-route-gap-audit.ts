// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>
/**
 * Read-only audit of where the published OpenAPI document and the Zod
 * schemas the routes enforce disagree. Reports:
 *   1. route files that Zod-parse `request.body` without `openApiBody(...)`
 *      for that schema (static scan of apps/api/src/routes);
 *   2. with --spec, operations of the exported spec (default: repo-root
 *      openapi.json from `pnpm --filter @tahti/api openapi:export`) missing a
 *      success body, a request body or tags.
 *
 * Writes nothing. --json prints the result as JSON; --max <n> (default 40)
 * limits the lines per section.
 *
 *   pnpm --filter @tahti/api exec tsx scripts/openapi-route-gap-audit.ts [--spec [file]] [--json] [--max 40]
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import {
  findSpecGaps,
  findUndocumentedZodBodies,
  type OpenApiSpecLike,
} from '../src/lib/openapi-route-gaps.js'

const repoRoot = resolve(import.meta.dirname, '../../..')
const routesDir = resolve(import.meta.dirname, '../src/routes')

function routeSources(dir: string, out = new Map<string, string>()): Map<string, string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) routeSources(path, out)
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      out.set(relative(repoRoot, path), readFileSync(path, 'utf8'))
    }
  }
  return out
}

function parseArgs(argv: string[]) {
  const args = { spec: null as string | null, json: false, max: 40 }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--json') args.json = true
    else if (arg === '--max') args.max = Number(argv[++i])
    else if (arg === '--spec') {
      const next = argv[i + 1]
      args.spec = next && !next.startsWith('-') ? (i++, next) : resolve(repoRoot, 'openapi.json')
    } else throw new Error(`Unknown option ${arg}`)
  }
  if (!Number.isInteger(args.max) || args.max < 1) throw new Error('--max needs a positive integer')
  return args
}

const args = parseArgs(process.argv.slice(2))
const bodies = findUndocumentedZodBodies(routeSources(routesDir))
const specGaps = args.spec
  ? findSpecGaps(JSON.parse(readFileSync(args.spec, 'utf8')) as OpenApiSpecLike)
  : null

if (args.json) {
  console.log(JSON.stringify({ undocumentedZodBodies: bodies, specGaps }, null, 2))
} else {
  console.log(`Zod-parsed request bodies missing from the spec: ${bodies.length}`)
  for (const row of bodies.slice(0, args.max)) console.log(`  ${row.file}  ${row.schema}`)
  if (bodies.length > args.max) console.log(`  ... ${bodies.length - args.max} more (--max)`)
  if (specGaps) {
    console.log(`\nSpec operations with gaps: ${specGaps.length}`)
    for (const row of specGaps.slice(0, args.max)) {
      console.log(`  ${row.method.toUpperCase().padEnd(6)} ${row.path}  ${row.gaps.join(', ')}`)
    }
    if (specGaps.length > args.max) console.log(`  ... ${specGaps.length - args.max} more (--max)`)
  }
}
