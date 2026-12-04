// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const
const BODY_METHODS = new Set(['post', 'put', 'patch'])

interface OpenApiOperation {
  tags?: string[]
  requestBody?: unknown
  responses?: Record<string, { content?: unknown } | undefined>
}

export interface OpenApiSpecLike {
  paths?: Record<string, Record<string, OpenApiOperation | undefined> | undefined>
}

export type SpecGapKind = 'no-success-schema' | 'no-request-body' | 'no-tags'

export interface SpecGap {
  method: string
  path: string
  gaps: SpecGapKind[]
}

/** A success status that has nothing to describe. */
const BODYLESS_SUCCESS = /^(?:204|205|3\d\d)$/

/**
 * Operations in an exported OpenAPI document that miss a documented success
 * body, a request body (post/put/patch only; many action routes legitimately
 * take none, so read it as a candidate list) or a tag.
 */
export function findSpecGaps(spec: OpenApiSpecLike): SpecGap[] {
  const out: SpecGap[] = []
  for (const [path, operations] of Object.entries(spec.paths ?? {})) {
    for (const method of METHODS) {
      const operation = operations?.[method]
      if (!operation) continue
      const gaps: SpecGapKind[] = []
      const success = Object.entries(operation.responses ?? {}).filter(([code]) =>
        /^[23]/.test(code),
      )
      const described = success.some(
        ([code, response]) => response?.content || BODYLESS_SUCCESS.test(code),
      )
      if (!described) gaps.push('no-success-schema')
      if (BODY_METHODS.has(method) && !operation.requestBody) gaps.push('no-request-body')
      if (!operation.tags?.length) gaps.push('no-tags')
      if (gaps.length > 0) out.push({ method, path, gaps })
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method))
}

export interface UndocumentedZodBody {
  file: string
  schema: string
}

const ZOD_BODY = /\b([A-Z]\w*Schema)\.(?:safeParse|parse)\(\s*request\.body\s*\)/g

/**
 * Route files that validate `request.body` with a Zod schema but never hand
 * the same schema to `openApiBody(...)`, so the published spec does not show
 * the request body the handler enforces. One entry per file and schema.
 */
export function findUndocumentedZodBodies(sources: Map<string, string>): UndocumentedZodBody[] {
  const out: UndocumentedZodBody[] = []
  for (const [file, source] of sources) {
    const seen = new Set<string>()
    for (const match of source.matchAll(ZOD_BODY)) {
      const schema = match[1]!
      if (seen.has(schema)) continue
      seen.add(schema)
      if (!new RegExp(`openApiBody\\(\\s*${schema}\\b`).test(source)) out.push({ file, schema })
    }
  }
  return out.sort((a, b) => a.file.localeCompare(b.file) || a.schema.localeCompare(b.schema))
}
