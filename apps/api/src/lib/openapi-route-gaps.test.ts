// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import { findSpecGaps, findUndocumentedZodBodies } from './openapi-route-gaps.js'

describe('findSpecGaps', () => {
  it('lists operations missing a success body, request body or tag', () => {
    const json = { content: { 'application/json': {} } }
    const gaps = findSpecGaps({
      paths: {
        '/ok': { get: { tags: ['a'], responses: { '200': json } } },
        '/gone': { delete: { tags: ['a'], responses: { '204': {} } } },
        '/redirect': { get: { tags: ['a'], responses: { '302': {} } } },
        '/bare': { post: { responses: { '200': {} } } },
        '/documented-post': { post: { tags: ['a'], requestBody: {}, responses: { '200': json } } },
        '/get-no-body': { get: { tags: ['a'], responses: { '200': json } } },
      },
    })
    expect(gaps).toEqual([
      { method: 'post', path: '/bare', gaps: ['no-success-schema', 'no-request-body', 'no-tags'] },
    ])
  })
})

describe('findUndocumentedZodBodies', () => {
  it('flags a Zod-parsed body whose schema is not passed to openApiBody', () => {
    const sources = new Map([
      [
        'a.ts',
        `body: openApiBody(DocumentedSchema, 'Documented')
         DocumentedSchema.safeParse(request.body)
         MissingSchema.safeParse(request.body)
         MissingSchema.parse(request.body)
         const x = Other.safeParse(request.query)`,
      ],
      ['b.ts', 'no routes here'],
    ])
    expect(findUndocumentedZodBodies(sources)).toEqual([{ file: 'a.ts', schema: 'MissingSchema' }])
  })
})
