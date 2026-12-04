// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it, vi } from 'vitest'
import { findSpecGaps } from '../../lib/openapi-route-gaps.js'
import { withArtistApi } from '../../test/test-context.js'

vi.mock('../../lib/minio.js', () => ({
  presignedPutUrl: vi.fn().mockResolvedValue('https://minio.test/presigned'),
  presignedGetUrl: vi.fn().mockResolvedValue('https://minio.test/get'),
  s3: {},
}))

const PREFIX = 'prepare-openapi-'
const PATH = '/api/uploads/prepare'

describe('POST /api/uploads/prepare request body in OpenAPI', () => {
  it('documents the Zod body the handler enforces', async () => {
    await withArtistApi(
      { prefix: PREFIX, username: 'prepare-openapi-artist' },
      async ({ app, cookie }) => {
        const spec = app.swagger() as Parameters<typeof findSpecGaps>[0] & {
          paths: Record<string, Record<string, { requestBody?: unknown }>>
        }
        const schema = JSON.stringify(spec.paths[PATH]?.post?.requestBody)
        expect(schema).toContain('filename')
        expect(schema).toContain('contentType')
        expect(schema).toContain('fileSizeBytes')
        const gap = findSpecGaps(spec).find((row) => row.path === PATH)
        expect(gap).toBeUndefined()

        const ok = await app.inject({
          method: 'POST',
          url: PATH,
          headers: { cookie },
          payload: {
            filename: 'track.mp3',
            contentType: 'audio/mpeg',
            fileSizeBytes: 1024 * 1024,
            title: 'My Track',
          },
        })
        expect(ok.statusCode).toBe(200)
        expect(ok.json().uploadUrl).toContain('https://minio.test/')

        const bad = await app.inject({
          method: 'POST',
          url: PATH,
          headers: { cookie },
          payload: {
            filename: 'track.mp3',
            contentType: 'video/mp4',
            fileSizeBytes: 1024 * 1024,
          },
        })
        expect(bad.statusCode).toBe(400)
      },
    )
  })
})
