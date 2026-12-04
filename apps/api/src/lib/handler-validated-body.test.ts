// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../server.js'
import { findSpecGaps } from './openapi-route-gaps.js'

const DOCUMENTED = [
  '/api/uploads/prepare',
  '/api/uploads/complete',
  '/api/v1/listen/heartbeat',
  '/api/listen-events',
]

describe('request bodies documented with handlerValidatedBody', () => {
  let app: Awaited<ReturnType<typeof buildApp>>

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
  })

  afterAll(async () => {
    await app.close()
  })

  it('publish the Zod body in the OpenAPI document', () => {
    const spec = app.swagger() as Parameters<typeof findSpecGaps>[0] & {
      paths: Record<string, Record<string, { requestBody?: unknown }>>
    }
    for (const path of DOCUMENTED) {
      expect(spec.paths[path]?.post?.requestBody, path).toBeDefined()
      expect(
        findSpecGaps(spec).find((row) => row.path === path && row.method === 'post'),
        path,
      ).toBeUndefined()
    }
    expect(JSON.stringify(spec.paths['/api/v1/listen/heartbeat']!.post!.requestBody)).toContain(
      'soundId',
    )
  })

  it('still answer with the handler message, not a Fastify schema error', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/listen-events',
      payload: { soundId: 42 },
    })
    expect(res.statusCode).toBe(400)
    expect(res.json().error).not.toMatch(/^body\//)
  })
})
