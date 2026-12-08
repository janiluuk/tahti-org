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

const PREFIX = 'admin-station-suggestions-'

describe('Admin radio station suggestions', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let boardCookie: string
  let boardId: string
  let listenerCookie: string
  let listenerId: string
  const presetIds: string[] = []

  const suggest = (
    name: string,
    data: Partial<{
      status: 'PENDING' | 'APPROVED' | 'REJECTED'
      submitterId: string | null
      language: string
      bitrateKbps: number | null
      logoUrl: string | null
      createdAt: Date
    }> = {},
  ) =>
    prisma.radioStationSuggestion.create({
      data: {
        submitterId: data.submitterId === undefined ? listenerId : data.submitterId,
        name: `${PREFIX}${name}`,
        language: data.language ?? 'Finnish',
        bitrateKbps: data.bitrateKbps === undefined ? 128 : data.bitrateKbps,
        logoUrl: data.logoUrl === undefined ? null : data.logoUrl,
        streamUrl: `https://stream.example.fi/${PREFIX}${name}.mp3`,
        status: data.status,
        createdAt: data.createdAt,
      },
    })

  const list = async (query = '') => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/admin/radio-station-suggestions${query}`,
      headers: { cookie: boardCookie },
    })
    return {
      res,
      ours: (res.json().items ?? []).filter((i: { name: string }) => i.name.startsWith(PREFIX)),
    }
  }

  const post = (id: string, action: 'approve' | 'reject', cookie?: string, payload?: object) =>
    app.inject({
      method: 'POST',
      url: `/api/admin/radio-station-suggestions/${id}/${action}`,
      ...(cookie ? { headers: { cookie } } : {}),
      ...(payload ? { payload } : {}),
    })

  const reviewNotices = () =>
    prisma.notification.findMany({
      where: { userId: listenerId, type: 'RADIO_STATION_REVIEWED' },
    })

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const listener = await createTestArtist(prisma, {
      email: `${PREFIX}listener@example.com`,
      username: `${PREFIX}listener`,
      displayName: 'Radio Listener',
    })
    const board = await createTestArtist(prisma, {
      email: `${PREFIX}board@example.com`,
      username: `${PREFIX}board`,
      isBoard: true,
      isMember: true,
    })
    listenerId = listener.id
    boardId = board.id
    listenerCookie = await sessionCookieFor(prisma, listener.id)
    boardCookie = await sessionCookieFor(prisma, board.id)
  })

  afterAll(async () => {
    await prisma.internetRadioPreset.deleteMany({ where: { id: { in: presetIds } } })
    await prisma.radioStationSuggestion.deleteMany({
      where: { name: { startsWith: PREFIX } },
    })
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  it('requires a signed-in board member on every route', async () => {
    const pending = await suggest('guarded')
    const calls = [
      ['GET', '/api/admin/radio-station-suggestions'],
      ['POST', `/api/admin/radio-station-suggestions/${pending.id}/approve`],
      ['POST', `/api/admin/radio-station-suggestions/${pending.id}/reject`],
    ] as const
    for (const [method, url] of calls) {
      const anonymous = await app.inject({ method, url })
      expect(anonymous.statusCode, `${method} ${url}`).toBe(401)
      const listener = await app.inject({ method, url, headers: { cookie: listenerCookie } })
      expect(listener.statusCode, `${method} ${url}`).toBe(403)
    }
    const stored = await prisma.radioStationSuggestion.findUniqueOrThrow({
      where: { id: pending.id },
    })
    expect(stored.status).toBe('PENDING')
    expect(await reviewNotices()).toHaveLength(0)
  })

  it('lists suggestions oldest first with the submitter and filters by status', async () => {
    const older = await suggest('older', {
      createdAt: new Date('2026-01-01T10:00:00Z'),
      logoUrl: 'https://img.example/older.png',
      bitrateKbps: null,
    })
    await suggest('approved', { status: 'APPROVED', createdAt: new Date('2026-01-02T10:00:00Z') })
    await suggest('rejected', { status: 'REJECTED', createdAt: new Date('2026-01-03T10:00:00Z') })
    await suggest('anonymous', { submitterId: null, createdAt: new Date('2026-01-04T10:00:00Z') })

    const all = await list()
    expect(all.res.statusCode).toBe(200)
    const names = all.ours.map((i: { name: string }) => i.name.slice(PREFIX.length))
    expect(names.slice(0, 5)).toEqual(['older', 'approved', 'rejected', 'anonymous', 'guarded'])
    expect(all.ours[0]).toMatchObject({
      id: older.id,
      status: 'PENDING',
      language: 'Finnish',
      bitrateKbps: null,
      logoUrl: 'https://img.example/older.png',
      streamUrl: `https://stream.example.fi/${PREFIX}older.mp3`,
      rejectionNote: null,
      createdAt: '2026-01-01T10:00:00.000Z',
      submitter: { username: `${PREFIX}listener`, displayName: 'Radio Listener' },
    })
    expect(all.ours[3].submitter).toBeNull()

    const pending = await list('?status=PENDING')
    expect(pending.ours.every((i: { status: string }) => i.status === 'PENDING')).toBe(true)
    expect(pending.ours.map((i: { name: string }) => i.name)).not.toContain(`${PREFIX}approved`)
    const approved = await list('?status=APPROVED')
    expect(approved.ours.map((i: { name: string }) => i.name)).toEqual([`${PREFIX}approved`])
    const rejected = await list('?status=REJECTED')
    expect(rejected.ours.map((i: { name: string }) => i.name)).toEqual([`${PREFIX}rejected`])
  })

  it('falls back to the username when the submitter has a blank display name', async () => {
    await prisma.user.update({ where: { id: listenerId }, data: { displayName: '   ' } })
    const blank = await suggest('blank-name', { createdAt: new Date('2026-02-01T10:00:00Z') })
    const { ours } = await list('?status=PENDING')
    const row = ours.find((i: { id: string }) => i.id === blank.id)
    expect(row.submitter).toEqual({
      username: `${PREFIX}listener`,
      displayName: `${PREFIX}listener`,
    })
    await prisma.user.update({ where: { id: listenerId }, data: { displayName: 'Radio Listener' } })
  })

  it('rejects an unknown status filter', async () => {
    const { res } = await list('?status=ARCHIVED')
    expect(res.statusCode).toBe(400)
    expect(res.json().error).toBe('Invalid status')
  })

  it('approves into a disabled preset, stamps the reviewer and tells the submitter', async () => {
    const withoutBitrate = await suggest('no-bitrate', { bitrateKbps: null, language: 'Swedish' })
    const res = await post(withoutBitrate.id, 'approve', boardCookie)
    expect(res.statusCode).toBe(200)
    const { presetId } = res.json() as { presetId: string }
    presetIds.push(presetId)
    expect(res.json()).toMatchObject({ ok: true, status: 'APPROVED' })

    const preset = await prisma.internetRadioPreset.findUniqueOrThrow({ where: { id: presetId } })
    expect(preset).toMatchObject({
      name: `${PREFIX}no-bitrate`,
      description: 'Swedish',
      enabled: false,
      iconUrl: null,
    })
    const stored = await prisma.radioStationSuggestion.findUniqueOrThrow({
      where: { id: withoutBitrate.id },
    })
    expect(stored).toMatchObject({ status: 'APPROVED', presetId, reviewedById: boardId })
    expect(stored.reviewedAt).not.toBeNull()
    expect((await reviewNotices()).length).toBeGreaterThanOrEqual(1)
  })

  it('does not review the same suggestion twice', async () => {
    const reviewed = await suggest('twice')
    const presetsBefore = await prisma.internetRadioPreset.count()
    const first = await post(reviewed.id, 'reject', boardCookie, { note: 'Dead stream' })
    expect(first.statusCode).toBe(200)
    expect(first.json()).toEqual({ ok: true, status: 'REJECTED', presetId: null })

    const approve = await post(reviewed.id, 'approve', boardCookie)
    expect(approve.statusCode).toBe(409)
    expect(approve.json().error).toBe('This suggestion was already reviewed')
    const reject = await post(reviewed.id, 'reject', boardCookie, { note: 'again' })
    expect(reject.statusCode).toBe(409)
    expect(await prisma.internetRadioPreset.count()).toBe(presetsBefore)
    const stored = await prisma.radioStationSuggestion.findUniqueOrThrow({
      where: { id: reviewed.id },
    })
    expect(stored.rejectionNote).toBe('Dead stream')
  })

  it('stores a trimmed rejection note, or none, and notifies the submitter', async () => {
    const before = (await reviewNotices()).length
    const noted = await suggest('noted')
    const plain = await suggest('plain')
    expect(
      (await post(noted.id, 'reject', boardCookie, { note: '  Wrong genre  ' })).statusCode,
    ).toBe(200)
    expect((await post(plain.id, 'reject', boardCookie)).statusCode).toBe(200)

    const notedRow = await prisma.radioStationSuggestion.findUniqueOrThrow({
      where: { id: noted.id },
    })
    expect(notedRow).toMatchObject({
      status: 'REJECTED',
      rejectionNote: 'Wrong genre',
      reviewedById: boardId,
    })
    const plainRow = await prisma.radioStationSuggestion.findUniqueOrThrow({
      where: { id: plain.id },
    })
    expect(plainRow).toMatchObject({ status: 'REJECTED', rejectionNote: null })
    expect((await reviewNotices()).length).toBe(before + 2)
  })

  it('validates the reject body and the ids', async () => {
    const pending = await suggest('validation')
    const tooLong = await post(pending.id, 'reject', boardCookie, { note: 'x'.repeat(501) })
    expect(tooLong.statusCode).toBe(400)
    const wrongType = await post(pending.id, 'reject', boardCookie, { note: 12 })
    expect(wrongType.statusCode).toBe(400)
    const stored = await prisma.radioStationSuggestion.findUniqueOrThrow({
      where: { id: pending.id },
    })
    expect(stored.status).toBe('PENDING')

    expect((await post('does-not-exist', 'approve', boardCookie)).statusCode).toBe(404)
    expect((await post('does-not-exist', 'reject', boardCookie)).statusCode).toBe(404)
  })

  it('reviews a suggestion whose submitter is gone without notifying anyone', async () => {
    const orphan = await suggest('orphan', { submitterId: null })
    const before = (await reviewNotices()).length
    const res = await post(orphan.id, 'reject', boardCookie, { note: 'Nobody to tell' })
    expect(res.statusCode).toBe(200)
    expect((await reviewNotices()).length).toBe(before)
  })
})
