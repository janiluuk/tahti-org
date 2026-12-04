// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect } from 'vitest'
import { withArtistApi } from '../../test/test-context.js'

describe('/api/me/notification-preferences', () => {
  it('reads and turns off Studio job notices', async () => {
    await withArtistApi(
      { prefix: 'notification-prefs-', username: 'notification-prefs-user' },
      async ({ app, cookie }) => {
        const before = await app.inject({
          method: 'GET',
          url: '/api/me/notification-preferences',
          headers: { cookie },
        })
        expect(before.json().notifyStudioJobsInApp).toBe(true)
        const patch = await app.inject({
          method: 'PATCH',
          url: '/api/me/notification-preferences',
          headers: { cookie },
          payload: { notifyStudioJobsInApp: false },
        })
        expect(patch.statusCode).toBe(200)
        expect(patch.json().notifyStudioJobsInApp).toBe(false)
      },
    )
  })
})
