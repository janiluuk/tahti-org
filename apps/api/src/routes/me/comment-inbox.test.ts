// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '@tahti/db'
import { buildApp } from '../../server.js'
import {
  cleanupUsersByEmailPrefix,
  createReadySound,
  createTestArtist,
  sessionCookieFor,
} from '../../test/helpers.js'

const PREFIX = 'comment-inbox-'

describe('Studio comments inbox and threaded replies', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let artistCookie: string
  let fanCookie: string
  let otherCookie: string
  let fanId: string
  let artistSlug: string
  let soundId: string
  let otherSoundId: string

  beforeAll(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    const artist = await createTestArtist(prisma, {
      email: `${PREFIX}artist@example.com`,
      username: `${PREFIX}artist`,
      displayName: 'Inbox Artist',
    })
    const fan = await createTestArtist(prisma, {
      email: `${PREFIX}fan@example.com`,
      username: `${PREFIX}fan`,
      displayName: 'Curious Fan',
    })
    const other = await createTestArtist(prisma, {
      email: `${PREFIX}other@example.com`,
      username: `${PREFIX}other`,
    })
    fanId = fan.id
    artistCookie = await sessionCookieFor(prisma, artist.id)
    fanCookie = await sessionCookieFor(prisma, fan.id)
    otherCookie = await sessionCookieFor(prisma, other.id)
    artistSlug = artist.channel!.slug
    soundId = (await createReadySound(prisma, artist.channel!.id, 'Inbox Track')).id
    otherSoundId = (await createReadySound(prisma, other.channel!.id, 'Elsewhere')).id
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, PREFIX)
    await app.close()
  })

  const post = (cookie: string, url: string, payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url, headers: { cookie }, payload })
  const inbox = async (query = '') =>
    (
      await app.inject({
        method: 'GET',
        url: `/api/me/comments/inbox${query}`,
        headers: { cookie: artistCookie },
      })
    ).json()

  it("collects comments and questions from others on the artist's things, questions first", async () => {
    const plain = await post(fanCookie, `/api/comments/track/${soundId}`, { body: 'Love this' })
    expect(plain.statusCode).toBe(201)
    expect(plain.json()).toMatchObject({ isQuestion: false, parentId: null })
    const question = await post(fanCookie, `/api/comments/channel/${artistSlug}`, {
      body: 'Will you play Helsinki?',
      isQuestion: true,
    })
    expect(question.json()).toMatchObject({ isQuestion: true })
    await post(artistCookie, `/api/comments/track/${soundId}`, { body: 'My own note' })
    await post(fanCookie, `/api/comments/track/${otherSoundId}`, { body: 'Not for this artist' })

    const all = await inbox()
    expect(all.items.map((i: { body: string }) => i.body)).toEqual([
      'Will you play Helsinki?',
      'Love this',
    ])
    expect(all.items[0]).toMatchObject({
      isQuestion: true,
      answered: false,
      unread: true,
      authorDisplayName: 'Curious Fan',
      target: { kind: 'channel', url: `/c/${artistSlug}` },
    })
    expect(all.items[1].target).toMatchObject({ kind: 'track', title: 'Inbox Track' })
    expect(all.unreadCount).toBe(2)
    expect(all.unansweredQuestionCount).toBe(1)
    expect((await inbox('?filter=questions')).items).toHaveLength(1)
  })

  it('replies in a thread, notifies the asker and marks the question answered', async () => {
    const [question] = (await inbox('?filter=questions')).items
    const answer = await post(artistCookie, `/api/comments/channel/${artistSlug}`, {
      body: 'Yes, in March!',
      parentId: question.id,
      isQuestion: true,
    })
    expect(answer.statusCode).toBe(201)
    expect(answer.json()).toMatchObject({ parentId: question.id, isQuestion: false })

    const notice = await prisma.notification.findFirst({
      where: { userId: fanId, type: 'NEW_COMMENT' },
      orderBy: { createdAt: 'desc' },
    })
    expect(notice).toMatchObject({
      title: 'Inbox Artist replied to your comment',
      body: 'Yes, in March!',
      url: `/c/${artistSlug}`,
    })

    const after = await inbox()
    const answered = after.items.find((i: { id: string }) => i.id === question.id)
    expect(answered.answered).toBe(true)
    expect(answered.replies.map((r: { body: string }) => r.body)).toEqual(['Yes, in March!'])
    expect(after.unansweredQuestionCount).toBe(0)
    expect((await inbox('?filter=unanswered')).items.map((i: { body: string }) => i.body)).toEqual([
      'Love this',
    ])

    const publicList = await app.inject({
      method: 'GET',
      url: `/api/comments/channel/${artistSlug}`,
    })
    const reply = publicList
      .json()
      .comments.find((c: { body: string }) => c.body === 'Yes, in March!')
    expect(reply.parentId).toBe(question.id)
  })

  it('refuses a reply to a reply or to a comment on another target', async () => {
    const [question] = (await inbox('?filter=questions')).items
    const nested = await post(fanCookie, `/api/comments/channel/${artistSlug}`, {
      body: 'Thanks!',
      parentId: question.replies[0].id,
    })
    expect(nested.statusCode).toBe(400)
    const elsewhere = await post(otherCookie, `/api/comments/track/${otherSoundId}`, {
      body: 'Wrong place',
      parentId: question.id,
    })
    expect(elsewhere.statusCode).toBe(400)
  })

  it('clears the unread count once the artist has looked', async () => {
    const seen = await app.inject({
      method: 'POST',
      url: '/api/me/comments/inbox/seen',
      headers: { cookie: artistCookie },
    })
    expect(seen.statusCode).toBe(204)
    const after = await inbox()
    expect(after.unreadCount).toBe(0)
    expect(after.items.every((i: { unread: boolean }) => !i.unread)).toBe(true)
  })
})
