// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { zodToJsonSchema } from 'zod-to-json-schema'
import type { z } from 'zod'

/**
 * zod-to-json-schema with a `name` returns a $ref wrapper plus the real body under
 * `definitions` / `components.schemas`. Fastify swagger then stores only the $ref in
 * components, leaving Scalar with self-referential stubs and an empty docs UI.
 */
function unwrapNamedJsonSchema(
  json: Record<string, unknown>,
  name: string,
): Record<string, unknown> {
  const components = json.components as
    { schemas?: Record<string, Record<string, unknown>> } | undefined
  const fromComponents = components?.schemas?.[name]
  if (fromComponents) return { ...fromComponents }

  const definitions = json.definitions as Record<string, Record<string, unknown>> | undefined
  const fromDefinitions = definitions?.[name]
  if (fromDefinitions) return { ...fromDefinitions }

  const copy = { ...json }
  delete copy.$schema
  delete copy.$ref
  delete copy.definitions
  delete copy.components
  return copy
}

/** Convert a Zod schema to an OpenAPI 3.1 response object for Fastify route `schema.response`. */
function zodToOpenApiJson(schema: z.ZodTypeAny, name: string): Record<string, unknown> {
  const json = zodToJsonSchema(schema, {
    name,
    target: 'openApi3',
    $refStrategy: 'none',
  }) as Record<string, unknown>
  return unwrapNamedJsonSchema(json, name)
}

/** Fastify AJV rejects date-only strings (`2026-01-01`) when `format: date-time`
 * is set; Zod `coerce.date()` still accepts them. Drop the format on request
 * bodies so docs stay typed as string and runtime Zod remains the authority. */
function stripDateTimeFormats(node: unknown): void {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) stripDateTimeFormats(item)
    return
  }
  const obj = node as Record<string, unknown>
  if (obj.format === 'date-time') delete obj.format
  for (const value of Object.values(obj)) stripDateTimeFormats(value)
}

/** zod-to-json-schema's openApi3 target can emit `{ nullable: true }` for
 * `z.null()` with no `type`, which Fastify AJV rejects ("nullable cannot be
 * used without type"). Prefer `{ enum: [null] }` — Fastify's AJV accepts that
 * for a null-only field; `{ type: 'null' }` still 400s on inject payloads. */
function normalizeBareNullable(node: unknown): void {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) normalizeBareNullable(item)
    return
  }
  const obj = node as Record<string, unknown>
  if (obj.nullable === true && obj.type === undefined) {
    obj.enum = [null]
    delete obj.nullable
  }
  if (obj.type === 'null' && obj.enum === undefined) {
    obj.enum = [null]
    delete obj.type
  }
  for (const value of Object.values(obj)) normalizeBareNullable(value)
}

/** zod-to-json-schema's openApi3 target still emits draft-04 boolean
 * `exclusiveMinimum` / `exclusiveMaximum` for `.positive()` / `.negative()`.
 * Fastify AJV (OpenAPI 3) requires those fields to be numbers. */
function normalizeExclusiveBounds(node: unknown): void {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) normalizeExclusiveBounds(item)
    return
  }
  const obj = node as Record<string, unknown>
  if (obj.exclusiveMinimum === true) {
    const min = typeof obj.minimum === 'number' ? obj.minimum : 0
    obj.exclusiveMinimum = min
    delete obj.minimum
  }
  if (obj.exclusiveMaximum === true) {
    if (typeof obj.maximum === 'number') {
      obj.exclusiveMaximum = obj.maximum
      delete obj.maximum
    } else {
      delete obj.exclusiveMaximum
    }
  }
  for (const value of Object.values(obj)) normalizeExclusiveBounds(value)
}

export function openApiResponse(
  schema: z.ZodTypeAny,
  name: string,
): { 200: Record<string, unknown> } {
  return { 200: zodToOpenApiJson(schema, name) }
}

/** Request body schema for Fastify route `schema.body`. */
export function openApiBody(schema: z.ZodTypeAny, name: string): Record<string, unknown> {
  const json = zodToOpenApiJson(schema, name)
  stripDateTimeFormats(json)
  normalizeExclusiveBounds(json)
  normalizeBareNullable(json)
  return json
}

/** Multiple success status codes (e.g. 200 checkout URL vs 201 dev activation). */
export function openApiResponses(
  entries: Array<{ status: number; schema: z.ZodTypeAny; name: string }>,
): Record<number, Record<string, unknown>> {
  const out: Record<number, Record<string, unknown>> = {}
  for (const { status, schema, name } of entries) {
    out[status] = zodToOpenApiJson(schema, name)
  }
  return out
}

/** HTTP redirect with no response body (AGPL /source, etc.). */
export function openApiRedirectResponse(status = 302): Record<number, { type: 'null' }> {
  return {
    [status]: { type: 'null' },
  }
}

/** Empty success body (204 uninstall, unlink, revoke). Not a Fastify body schema. */
export function openApiNoContentResponse(status = 204): Record<number, { type: 'null' }> {
  return {
    [status]: { type: 'null' },
  }
}

const BINARY_MEDIA = /^(?:image|audio|video)\/|^application\/(?:zip|octet-stream|pdf)$/

/** A non-JSON success body (RSS, iCalendar, CSV, an image, a zip) by its
 * media type. Fastify only serializes JSON, so this documents the body
 * without touching what the handler sends. */
export function openApiMediaResponse(
  mediaType: string,
  status = 200,
): Record<
  number,
  { description: string; content: Record<string, { schema: Record<string, string> }> }
> {
  const schema: Record<string, string> = BINARY_MEDIA.test(mediaType)
    ? { type: 'string', format: 'binary' }
    : { type: 'string' }
  return {
    [status]: { description: mediaType, content: { [mediaType]: { schema } } },
  }
}

/** Register Zod schemas under OpenAPI `components.schemas` (PLAT-014). */
export function zodOpenApiComponents(
  schemas: Record<string, z.ZodTypeAny>,
): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {}
  for (const [name, schema] of Object.entries(schemas)) {
    const json = zodToJsonSchema(schema, {
      name,
      target: 'openApi3',
      $refStrategy: 'none',
    }) as Record<string, unknown>
    out[name] = unwrapNamedJsonSchema(json, name)
  }
  return out
}
