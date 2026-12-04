// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import { findSpecGaps } from '../../lib/openapi-route-gaps.js'
import { withArtistApi } from '../../test/test-context.js'

const PREFIX = 'posts-openapi-'
const PATH = '/api/me/posts/{id}/images/prepare'

describe('POST /api/me/posts/:id/images/prepare request body in OpenAPI', () => {
  it('documents the Zod body the handler enforces', async () => {
    await withArtistApi(
      { prefix: PREFIX, username: 'posts-openapi-artist' },
      async ({ app, prisma, artist, cookie }) => {
        const post = await prisma.artistPost.create({
          data: { userId: artist.id, body: 'Hello' },
        })

        const spec = app.swagger() as Parameters<typeof findSpecGaps>[0] & {
          paths: Record<string, Record<string, { requestBody?: unknown }>>
        }
        const schema = JSON.stringify(spec.paths[PATH]?.post?.requestBody)
        expect(schema).toContain('contentType')
        expect(schema).toContain('image/webp')
        const gap = findSpecGaps(spec).find((row) => row.path === PATH)
        expect(gap).toBeUndefined()

        const ok = await app.inject({
          method: 'POST',
          url: `/api/me/posts/${post.id}/images/prepare`,
          headers: { cookie },
          payload: { filename: 'a.png', contentType: 'image/png' },
        })
        expect(ok.statusCode).toBe(200)
        expect(ok.json().uploadKey).toContain(`/${post.id}/image-`)

        const bad = await app.inject({
          method: 'POST',
          url: `/api/me/posts/${post.id}/images/prepare`,
          headers: { cookie },
          payload: { filename: 'a.gif', contentType: 'image/gif' },
        })
        expect(bad.statusCode).toBe(400)
      },
    )
  })
})
