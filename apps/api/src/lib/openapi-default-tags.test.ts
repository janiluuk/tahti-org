// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import { defaultOpenApiTag } from './openapi-default-tags.js'

describe('defaultOpenApiTag', () => {
  it('tags a route by its section', () => {
    expect(defaultOpenApiTag('/api/admin/addons/:id')).toBe('admin')
    expect(defaultOpenApiTag('/internal/hls-auth')).toBe('internal')
    expect(defaultOpenApiTag('/api/me/sound/:id/cover')).toBe('tracks')
    expect(defaultOpenApiTag('/api/v1/u/:username/press-kit.zip')).toBe('channel')
    expect(defaultOpenApiTag('/api/og/track/:id')).toBe('discover')
    expect(defaultOpenApiTag('/api/me/groups')).toBe('groups')
    expect(defaultOpenApiTag('/api/me/something-new')).toBe('something-new')
  })

  it('leaves paths outside the API alone', () => {
    expect(defaultOpenApiTag('/')).toBeNull()
    expect(defaultOpenApiTag('/health')).toBeNull()
    expect(defaultOpenApiTag('/api/:id')).toBeNull()
  })
})
