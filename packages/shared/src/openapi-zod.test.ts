// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect } from 'vitest'
import { z } from 'zod'
import {
  openApiBody,
  openApiNoContentResponse,
  openApiRedirectResponse,
  openApiResponse,
  openApiResponses,
  zodOpenApiComponents,
  openApiMediaResponse,
} from './openapi-zod.js'

describe('openApiRedirectResponse', () => {
  it('returns null body schema for redirect status codes', () => {
    expect(openApiRedirectResponse(302)).toEqual({ 302: { type: 'null' } })
    expect(openApiRedirectResponse(301)).toEqual({ 301: { type: 'null' } })
  })
})

describe('openApiNoContentResponse', () => {
  it('returns null body schema for 204', () => {
    expect(openApiNoContentResponse()).toEqual({ 204: { type: 'null' } })
    expect(openApiNoContentResponse(204)).toEqual({ 204: { type: 'null' } })
  })
})

describe('openApiResponse', () => {
  it('wraps a Zod schema as a 200 OpenAPI response', () => {
    const schema = z.object({ ok: z.boolean() })
    const out = openApiResponse(schema, 'OkBody')
    expect(out[200]).toBeTruthy()
    expect(JSON.stringify(out[200])).toContain('ok')
  })

  it('inlines the schema body instead of a dangling components $ref', () => {
    const out = openApiResponse(z.object({ ok: z.boolean() }), 'OkBody')
    expect(out[200]).not.toHaveProperty('$ref')
    expect(JSON.stringify(out[200])).toContain('"ok"')
  })
})

describe('openApiBody', () => {
  it('drops date-time format so Fastify accepts date-only strings Zod coerces', () => {
    const schema = z.object({ at: z.coerce.date() })
    const body = openApiBody(schema, 'DatedBody')
    expect(body).toMatchObject({
      type: 'object',
      properties: { at: { type: 'string' } },
    })
    expect(JSON.stringify(body)).not.toContain('date-time')
  })

  it('rewrites boolean exclusiveMinimum from .positive() for Fastify AJV', () => {
    const body = openApiBody(z.object({ n: z.number().positive() }), 'PositiveBody')
    const n = (body.properties as Record<string, Record<string, unknown>>).n
    expect(typeof n.exclusiveMinimum).toBe('number')
    expect(n.exclusiveMinimum).not.toBe(true)
  })

  it('turns bare nullable from z.null() into enum [null] for Fastify AJV', () => {
    const body = openApiBody(z.object({ pictureUrl: z.null().optional() }), 'NullOnlyBody')
    const pictureUrl = (body.properties as Record<string, Record<string, unknown>>).pictureUrl
    expect(pictureUrl.enum).toEqual([null])
    expect(pictureUrl.nullable).toBeUndefined()
    expect(pictureUrl.type).toBeUndefined()
  })
})

describe('openApiResponses', () => {
  it('maps multiple status codes', () => {
    const a = z.object({ id: z.string() })
    const b = z.object({ error: z.string() })
    const out = openApiResponses([
      { status: 201, schema: a, name: 'Created' },
      { status: 400, schema: b, name: 'BadRequest' },
    ])
    expect(out[201]).toBeTruthy()
    expect(out[400]).toBeTruthy()
    expect(JSON.stringify(out[400])).toContain('error')
  })
})

describe('zodOpenApiComponents', () => {
  it('registers named component schemas', () => {
    const components = zodOpenApiComponents({
      Ping: z.object({ pong: z.literal(true) }),
    })
    expect(components.Ping).toBeTruthy()
    expect(JSON.stringify(components.Ping)).toContain('pong')
  })

  it('stores real schema bodies, not self-$ref stubs', () => {
    const components = zodOpenApiComponents({
      Ping: z.object({ pong: z.literal(true) }),
    })
    expect(components.Ping).not.toHaveProperty('$ref')
    expect(components.Ping).toMatchObject({
      type: 'object',
      properties: { pong: { type: 'boolean' } },
    })
    expect(JSON.stringify(components.Ping)).toContain('pong')
  })
})

describe('openApiMediaResponse', () => {
  it('documents text bodies as strings and files as binary', () => {
    expect(openApiMediaResponse('text/calendar')).toEqual({
      200: {
        description: 'text/calendar',
        content: { 'text/calendar': { schema: { type: 'string' } } },
      },
    })
    expect(openApiMediaResponse('application/zip')[200].content['application/zip'].schema).toEqual({
      type: 'string',
      format: 'binary',
    })
  })
})
