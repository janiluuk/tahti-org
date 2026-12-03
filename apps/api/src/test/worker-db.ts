// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

// One Postgres database per Vitest worker (PLAT-012). The Prisma schema spans
// several Postgres schemas ("channel", "ledger", "engagement", …), so a
// per-worker `?schema=` cannot isolate it; each worker gets a whole database
// cloned from a template instead.
//
// globalSetup snapshots the migrated test database into `<db>_tpl` before any
// test connects, and each worker clones `<db>_w<VITEST_POOL_ID>` from that on
// first use. Cloning from the base database directly would fail whenever
// another workspace project (worker, db, api-client tests) holds a connection
// to it.

import type { PrismaClient } from '@tahti/db'

export const DEFAULT_TEST_DATABASE_URL = 'postgresql://tahti:tahti_dev@localhost:5432/tahti'

/** Default on; `TAHTI_TEST_DB_PER_WORKER=0` restores one shared database with
 * files run sequentially. */
export function perWorkerDbEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.TAHTI_TEST_DB_PER_WORKER !== '0'
}

export function databaseName(url: string): string {
  return decodeURIComponent(new URL(url).pathname.replace(/^\//, ''))
}

export function withDatabase(url: string, name: string): string {
  const u = new URL(url)
  u.pathname = `/${encodeURIComponent(name)}`
  return u.toString()
}

export function templateName(baseUrl: string): string {
  return `${databaseName(baseUrl)}_tpl`
}

export function workerDatabaseName(baseUrl: string, poolId: string): string {
  return `${databaseName(baseUrl)}_w${poolId}`
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`
}

async function adminClient(baseUrl: string): Promise<PrismaClient> {
  // Imported late: @tahti/db creates the shared client on import, and env.ts
  // must point DATABASE_URL at the worker database before that happens.
  const { PrismaClient } = await import('@tahti/db')
  // One connection, so the session-level advisory lock below and the
  // CREATE DATABASE it guards run on the same Postgres session.
  const url = new URL(withDatabase(baseUrl, 'postgres'))
  url.searchParams.set('connection_limit', '1')
  return new PrismaClient({ datasourceUrl: url.toString() })
}

// Serialises CREATE DATABASE … TEMPLATE across workers: Postgres refuses a
// clone while another session (including a concurrent clone) uses the template.
const CLONE_LOCK_KEY = 4_120_012

async function dropDatabase(admin: PrismaClient, name: string): Promise<void> {
  await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${quoteIdent(name)} WITH (FORCE)`)
}

async function listDatabases(admin: PrismaClient, prefix: string): Promise<string[]> {
  const rows = await admin.$queryRaw<{ datname: string }[]>`
    SELECT datname FROM pg_database WHERE starts_with(datname, ${prefix})`
  return rows.map((r) => r.datname)
}

/** globalSetup: drop the previous run's worker databases and snapshot the
 * base database into the template. Returns the template name. */
export async function prepareTemplate(baseUrl: string): Promise<string> {
  const admin = await adminClient(baseUrl)
  try {
    const base = databaseName(baseUrl)
    for (const name of await listDatabases(admin, `${base}_w`)) {
      if (/_w\d+$/.test(name)) await dropDatabase(admin, name)
    }
    const tpl = templateName(baseUrl)
    await dropDatabase(admin, tpl)
    try {
      await admin.$executeRawUnsafe(
        `CREATE DATABASE ${quoteIdent(tpl)} TEMPLATE ${quoteIdent(base)}`,
      )
    } catch (err) {
      throw new Error(
        `Could not snapshot ${base} into ${tpl} for per-worker test databases. ` +
          'Postgres refuses while another session (a dev API, psql, another test run) ' +
          'is connected to it. Close that session or run with TAHTI_TEST_DB_PER_WORKER=0.',
        { cause: err },
      )
    }
    return tpl
  } finally {
    await admin.$disconnect()
  }
}

/** globalSetup teardown: remove the template and every worker database. */
export async function dropWorkerDatabases(baseUrl: string): Promise<void> {
  const admin = await adminClient(baseUrl)
  try {
    const base = databaseName(baseUrl)
    for (const name of await listDatabases(admin, `${base}_`)) {
      if (/_(w\d+|tpl)$/.test(name)) await dropDatabase(admin, name)
    }
  } finally {
    await admin.$disconnect()
  }
}

/** Worker: create `<db>_w<poolId>` from the template unless it exists. */
export async function ensureWorkerDatabase(
  baseUrl: string,
  template: string,
  poolId: string,
): Promise<void> {
  const name = workerDatabaseName(baseUrl, poolId)
  const admin = await adminClient(baseUrl)
  try {
    await admin.$executeRaw`SELECT pg_advisory_lock(${CLONE_LOCK_KEY})`
    try {
      const rows = await admin.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM pg_database WHERE datname = ${name}`
      if (!rows[0]?.n) {
        await admin.$executeRawUnsafe(
          `CREATE DATABASE ${quoteIdent(name)} TEMPLATE ${quoteIdent(template)}`,
        )
      }
    } finally {
      await admin.$executeRaw`SELECT pg_advisory_unlock(${CLONE_LOCK_KEY})`
    }
  } finally {
    await admin.$disconnect()
  }
}
