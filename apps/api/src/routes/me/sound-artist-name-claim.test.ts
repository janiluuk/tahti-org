// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createReadySound,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const PREFIX = 'name-claim-'

describe('artist name on a track', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let cookie: string
  let soundId: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await createTestArtist(prisma, {
      email: `${PREFIX}famous@example.com`,
      username: 'name-claim-famous',
      displayName: 'Aurora Borealis Claimtest',
    })
    const me = await createTestArtist(prisma, {
      email: `${PREFIX}me@example.com`,
      username: 'name-claim-me',
      displayName: 'Plain Uploader',
    })
    const channel = await prisma.channel.findFirstOrThrow({ where: { userId: me.id } })
    soundId = (await createReadySound(prisma, channel.id)).id
    cookie = await sessionCookieFor(prisma, me.id)
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  const patch = (body: unknown) =>
    app.inject({
      method: 'PATCH',
      url: `/api/me/sound/${soundId}`,
      headers: { cookie },
      payload: body as object,
    })

  it("refuses another artist's display name, ignoring case and spacing", async () => {
    const res = await patch({ artistName: '  aurora  borealis CLAIMTEST ' })
    expect(res.statusCode).toBe(400)
    expect(res.json().error).toBe('artist_name_claimed')
  })

  it('allows it when that artist is credited by profile, and allows your own name', async () => {
    const credited = await patch({
      artistName: 'Aurora Borealis Claimtest',
      credits: [{ role: 'performer', name: 'Aurora', artistUsername: 'name-claim-famous' }],
    })
    expect(credited.statusCode).toBe(200)
    const own = await patch({ artistName: 'Plain Uploader' })
    expect(own.statusCode).toBe(200)
    const other = await patch({ artistName: 'Aurora Borealis & Friends' })
    expect(other.statusCode).toBe(200)
  })
})
