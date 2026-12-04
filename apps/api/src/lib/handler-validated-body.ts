// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

/**
 * Route option for a route whose `schema.body` (from `openApiBody`) is only
 * there for the published OpenAPI document: Fastify skips its own check and
 * the handler's Zod parse stays the single source of truth, with the same
 * 400 messages it always sent. Use it where the body schema is published
 * after the fact, so documenting a route never changes what it accepts.
 */
export const handlerValidatedBody = {
  validatorCompiler: () => (value: unknown) => ({ value }),
}
