// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { PrismaClient } from '@tahti/db'
import { prisma } from '@tahti/db'
import { buildApp } from '../server.js'
import {
  cleanupUsersByEmailPrefix,
  createTestArtist,
  sessionCookieFor,
  type TestArtistOptions,
} from './helpers.js'

type BuiltApp = Awaited<ReturnType<typeof buildApp>>
type TestArtist = Awaited<ReturnType<typeof createTestArtist>>

export interface ArtistApiTestContext {
  app: BuiltApp
  prisma: PrismaClient
  artist: TestArtist
  cookie: string
}

export type ArtistApiTestOptions = Omit<TestArtistOptions, 'email' | 'username'> & {
  prefix: string
  username?: string
  email?: string
}

/**
 * Boots a Fastify app, creates one artist (+ session cookie), runs `fn`, then
 * tears down the artist rows and the app. Use for route tests that only need
 * a single authenticated artist fixture.
 */
export async function withArtistApi(
  opts: ArtistApiTestOptions,
  fn: (ctx: ArtistApiTestContext) => Promise<void>,
): Promise<void> {
  const app = await buildApp({ logger: false })
  await app.ready()
  const username = opts.username ?? `${opts.prefix.replace(/-+$/, '')}-artist`
  const email = opts.email ?? `${opts.prefix}artist@example.com`
  try {
    await cleanupUsersByEmailPrefix(prisma, opts.prefix)
    const artist = await createTestArtist(prisma, {
      ...opts,
      email,
      username,
    })
    const cookie = await sessionCookieFor(prisma, artist.id)
    await fn({ app, prisma, artist, cookie })
  } finally {
    await cleanupUsersByEmailPrefix(prisma, opts.prefix)
    await app.close()
  }
}
