// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterEach, describe, expect, it, vi } from 'vitest'

const { createClient, connect, quit } = vi.hoisted(() => ({
  createClient: vi.fn(),
  connect: vi.fn(),
  quit: vi.fn(),
}))

vi.mock('redis', () => ({ createClient }))

import { closeSharedRedis, getSharedRedis } from './redis.js'

function fakeClient() {
  const client = { isOpen: false, on: vi.fn(), connect, quit }
  connect.mockImplementation(async () => {
    client.isOpen = true
  })
  quit.mockImplementation(async () => {
    client.isOpen = false
  })
  return client
}

describe('getSharedRedis', () => {
  afterEach(async () => {
    await closeSharedRedis()
    vi.clearAllMocks()
  })

  it('opens one connection for concurrent and repeated callers', async () => {
    createClient.mockReturnValue(fakeClient())
    const [a, b] = await Promise.all([getSharedRedis(), getSharedRedis()])
    const c = await getSharedRedis()
    expect(a).toBe(b)
    expect(a).toBe(c)
    expect(createClient).toHaveBeenCalledTimes(1)
    expect(connect).toHaveBeenCalledTimes(1)
  })

  it('tries again after a failed connect', async () => {
    createClient.mockReturnValue(fakeClient())
    connect.mockRejectedValueOnce(new Error('refused'))
    const client = fakeClient()
    createClient.mockReturnValueOnce(client)
    await expect(getSharedRedis()).rejects.toThrow('refused')
    createClient.mockReturnValue(fakeClient())
    await expect(getSharedRedis()).resolves.toBeDefined()
  })

  it('closes once and opens a fresh connection afterwards', async () => {
    createClient.mockReturnValue(fakeClient())
    const first = await getSharedRedis()
    await closeSharedRedis()
    expect(quit).toHaveBeenCalledTimes(1)
    createClient.mockReturnValue(fakeClient())
    const second = await getSharedRedis()
    expect(second).not.toBe(first)
  })
})
