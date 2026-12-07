// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const PREFIX = 'me-inet-radio-'

describe('/api/me/internet-radio', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let cookie: string
  let otherCookie: string
  let presetId: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const a = await createTestArtist(prisma, {
      email: `${PREFIX}a@example.com`,
      username: 'inet-me-a',
    })
    const b = await createTestArtist(prisma, {
      email: `${PREFIX}b@example.com`,
      username: 'inet-me-b',
    })
    cookie = await sessionCookieFor(prisma, a.id)
    otherCookie = await sessionCookieFor(prisma, b.id)
    const preset = await prisma.internetRadioPreset.create({
      data: {
        name: `${PREFIX}Preset FM`,
        genre: 'Jazz',
        streamUrl: 'https://stream.example.com/jazz',
      },
    })
    presetId = preset.id
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await prisma.internetRadioPreset.deleteMany({ where: { id: presetId } })
    await app.close()
  })

  const call = (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
    c = cookie,
  ) => app.inject({ method, url, headers: { cookie: c }, ...(payload ? { payload } : {}) })

  it('needs a session', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/me/internet-radio' })).statusCode).toBe(
      401,
    )
  })

  it('adds custom and preset stations in order, filling blanks from the preset', async () => {
    const custom = await call('POST', '/api/me/internet-radio', {
      name: 'Night FM',
      streamUrl: 'https://stream.example.com/night',
    })
    expect(custom.statusCode).toBe(201)
    expect(custom.json()).toMatchObject({ name: 'Night FM', position: 0, presetId: null })

    const fromPreset = await call('POST', '/api/me/internet-radio', { presetId })
    expect(fromPreset.statusCode).toBe(201)
    expect(fromPreset.json()).toMatchObject({
      name: `${PREFIX}Preset FM`,
      genre: 'Jazz',
      streamUrl: 'https://stream.example.com/jazz',
      position: 1,
      presetId,
    })

    const list = await call('GET', '/api/me/internet-radio')
    const { stations } = list.json() as { stations: Array<{ name: string }> }
    expect(stations.map((s) => s.name)).toEqual(['Night FM', `${PREFIX}Preset FM`])
  })

  it('rejects a station with neither preset nor name, and an unknown preset', async () => {
    expect((await call('POST', '/api/me/internet-radio', {})).statusCode).toBe(400)
    expect((await call('POST', '/api/me/internet-radio', { presetId: 'missing' })).statusCode).toBe(
      404,
    )
  })

  it('edits and deletes only the owner’s stations', async () => {
    const { stations } = (await call('GET', '/api/me/internet-radio')).json() as {
      stations: Array<{ id: string }>
    }
    const id = stations[0]!.id
    expect(
      (await call('PATCH', `/api/me/internet-radio/${id}`, { genre: 'Ambient' }, otherCookie))
        .statusCode,
    ).toBe(404)
    expect(
      (await call('DELETE', `/api/me/internet-radio/${id}`, undefined, otherCookie)).statusCode,
    ).toBe(404)

    const edited = await call('PATCH', `/api/me/internet-radio/${id}`, {
      genre: 'Ambient',
      iconUrl: null,
    })
    expect(edited.statusCode).toBe(200)
    expect(edited.json()).toMatchObject({ genre: 'Ambient', iconUrl: null })
    expect((await call('PATCH', `/api/me/internet-radio/${id}`, {})).statusCode).toBe(400)

    expect((await call('DELETE', `/api/me/internet-radio/${id}`)).statusCode).toBe(204)
    expect((await call('DELETE', `/api/me/internet-radio/${id}`)).statusCode).toBe(404)
  })
})

describe('/api/me/chat/settings', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let cookie: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    const a = await createTestArtist(prisma, {
      email: `${PREFIX}chat@example.com`,
      username: 'inet-me-chat',
    })
    cookie = await sessionCookieFor(prisma, a.id)
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('reads and toggles subscribers-only chat', async () => {
    const get = () =>
      app.inject({ method: 'GET', url: '/api/me/chat/settings', headers: { cookie } })
    expect((await get()).json()).toEqual({ subscribersOnly: false })
    const patched = await app.inject({
      method: 'PATCH',
      url: '/api/me/chat/settings',
      headers: { cookie },
      payload: { subscribersOnly: true },
    })
    expect(patched.json()).toEqual({ subscribersOnly: true })
    expect((await get()).json()).toEqual({ subscribersOnly: true })
    const bad = await app.inject({
      method: 'PATCH',
      url: '/api/me/chat/settings',
      headers: { cookie },
      payload: { subscribersOnly: 'yes' },
    })
    expect(bad.statusCode).toBe(400)
  })
})
