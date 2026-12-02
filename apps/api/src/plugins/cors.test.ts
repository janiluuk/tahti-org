// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import Fastify from 'fastify'
import { describe, expect, it, vi } from 'vitest'
import cors from './cors.js'

vi.mock('../config.js', () => ({ config: { isProd: true, appUrl: 'https://app.tahti.live' } }))

describe('Desktop production CORS', () => {
  it('allows exact native origins for credentialed requests and preflights', async () => {
    const app = Fastify()
    await app.register(cors)
    app.get('/probe', async () => ({ ok: true }))
    try {
      for (const origin of [
        'tauri://localhost',
        'http://tauri.localhost',
        'https://tauri.localhost',
      ]) {
        for (const method of ['GET', 'OPTIONS'] as const) {
          const response = await app.inject({ method, url: '/probe', headers: { origin } })
          expect(response.headers['access-control-allow-origin']).toBe(origin)
          expect(response.headers['access-control-allow-credentials']).toBe('true')
          expect(response.statusCode).toBe(method === 'GET' ? 200 : 204)
        }
      }
      for (const origin of [
        'http://localhost:5173',
        'tauri://evil',
        'https://tauri.localhost.evil.example',
      ]) {
        const response = await app.inject({ method: 'GET', url: '/probe', headers: { origin } })
        expect(response.headers['access-control-allow-origin']).toBeUndefined()
      }
    } finally {
      await app.close()
    }
  })
})

describe('Credentialed CORS list', () => {
  it('keeps every allowed origin credentialed while the list is unset', async () => {
    const app = Fastify()
    await app.register(cors)
    app.get('/probe', async () => ({ ok: true }))
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/probe',
        headers: { origin: 'https://someone.tahti.live' },
      })
      expect(response.headers['access-control-allow-credentials']).toBe('true')
      expect(response.headers['access-control-expose-headers']).toBe('X-CSRF-Token')

      const preflight = await app.inject({
        method: 'OPTIONS',
        url: '/probe',
        headers: { origin: 'https://app.tahti.live' },
      })
      expect(preflight.headers['access-control-allow-headers']).toContain('X-CSRF-Token')
    } finally {
      await app.close()
    }
  })

  it('drops credentials for allowed origins outside the list', async () => {
    const { config } = await import('../config.js')
    const mutable = config as { corsCredentialedOrigins?: string[] | null }
    mutable.corsCredentialedOrigins = ['https://tahti.live']
    const app = Fastify()
    await app.register(cors)
    app.get('/probe', async () => ({ ok: true }))
    try {
      const listed = await app.inject({
        method: 'GET',
        url: '/probe',
        headers: { origin: 'https://tahti.live' },
      })
      expect(listed.headers['access-control-allow-credentials']).toBe('true')

      for (const origin of ['https://app.tahti.live', 'tauri://localhost']) {
        const kept = await app.inject({ method: 'GET', url: '/probe', headers: { origin } })
        expect(kept.headers['access-control-allow-credentials']).toBe('true')
      }

      const sibling = await app.inject({
        method: 'GET',
        url: '/probe',
        headers: { origin: 'https://someone.tahti.live' },
      })
      expect(sibling.headers['access-control-allow-origin']).toBe('https://someone.tahti.live')
      expect(sibling.headers['access-control-allow-credentials']).toBeUndefined()
    } finally {
      mutable.corsCredentialedOrigins = null
      await app.close()
    }
  })
})
