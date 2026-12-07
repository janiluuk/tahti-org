// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { actorDisplayName, type PrismaClient } from '@tahti/db'

export type CommentTarget = { soundId: string } | { channelId: string } | { eventId: string }

/** The top-level comment a reply goes under. It has to be on the same
 * track, channel or event, and replies stay one level deep. */
export async function replyParent(
  prisma: PrismaClient,
  parentId: string | undefined,
  target: CommentTarget,
): Promise<{ ok: true; parent: { id: string; authorId: string } | null } | { ok: false }> {
  if (!parentId) return { ok: true, parent: null }
  const parent = await prisma.comment.findUnique({
    where: { id: parentId },
    select: {
      id: true,
      authorId: true,
      parentId: true,
      soundId: true,
      channelId: true,
      eventId: true,
    },
  })
  if (!parent || parent.parentId) return { ok: false }
  const sameTarget =
    ('soundId' in target && parent.soundId === target.soundId) ||
    ('channelId' in target && parent.channelId === target.channelId) ||
    ('eventId' in target && parent.eventId === target.eventId)
  return sameTarget
    ? { ok: true, parent: { id: parent.id, authorId: parent.authorId } }
    : { ok: false }
}

/** Tells the person who wrote a comment that someone answered it. */
export async function notifyCommentReply(
  prisma: PrismaClient,
  parentAuthorId: string,
  replier: { id: string; username: string; displayName: string | null },
  body: string,
  url: string,
): Promise<void> {
  if (parentAuthorId === replier.id) return
  const recipient = await prisma.user.findUnique({
    where: { id: parentAuthorId },
    select: { uiLocale: true },
  })
  const name = actorDisplayName(replier)
  const fi = recipient?.uiLocale?.toLowerCase().startsWith('fi') ?? false
  const excerpt = body.length > 140 ? `${body.slice(0, 139)}…` : body
  await prisma.notification.create({
    data: {
      userId: parentAuthorId,
      type: 'NEW_COMMENT',
      actorUserId: replier.id,
      title: fi ? `${name} vastasi kommenttiisi` : `${name} replied to your comment`,
      body: excerpt,
      url,
    },
  })
}
