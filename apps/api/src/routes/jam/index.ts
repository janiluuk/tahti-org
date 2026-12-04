// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync, FastifyRequest } from 'fastify'
import { Prisma } from '@tahti/db'
import type { JamSession, JamParticipant, User } from '@tahti/db'
import {
  CreateJamSessionSchema,
  JamParticipantControlUpdateSchema,
  JamStateUpdateSchema,
  JamTrackSchema,
  type JamEvent,
  type JamSessionView,
  type JamTrack,
  openApiBody,
  openApiNoContentResponse,
  openApiResponse,
  openApiResponses,
  JamSessionViewSchema,
} from '@tahti/shared'
import { requireAuth } from '../../plugins/auth.js'
import { generateJamCode } from '../../lib/jam-code.js'
import { publishToJam, subscribeToJam } from '../../lib/jam-broadcast.js'
import { isLastJamEventFor } from '../../lib/jam-stream.js'
import { userName } from '../../lib/safe-names.js'
import { isBlockedEitherWay } from '../../lib/user-blocks.js'

const sessionWithParticipants = {
  include: {
    participants: {
      where: { leftAt: null },
      include: {
        user: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      },
    },
  },
} satisfies Prisma.JamSessionDefaultArgs

type SessionWithParticipants = JamSession & {
  participants: (JamParticipant & {
    user: Pick<User, 'id' | 'username' | 'displayName' | 'avatarUrl'>
  })[]
}

/** `currentTrackJson` is trusted here — it's never round-tripped from the
 * client as raw JSON, only ever written by the /state handler below from an
 * already-validated JamStateUpdateSchema parse. */
function currentTrackFrom(json: unknown): JamTrack | null {
  if (json === null || json === undefined) return null
  const parsed = JamTrackSchema.safeParse(json)
  return parsed.success ? parsed.data : null
}

function serialize(session: SessionWithParticipants): JamSessionView {
  return {
    id: session.id,
    code: session.code,
    hostUserId: session.hostUserId,
    collectionId: session.collectionId,
    isPlaying: session.isPlaying,
    currentTrack: currentTrackFrom(session.currentTrackJson),
    positionSec: session.positionSec,
    positionUpdatedAt: session.positionUpdatedAt,
    createdAt: session.createdAt,
    endedAt: session.endedAt,
    participants: session.participants.map((p) => ({
      userId: p.user.id,
      username: p.user.username,
      displayName: userName(p.user),
      avatarUrl: p.user.avatarUrl,
      role: p.role,
      canControl: p.canControl,
      joinedAt: p.joinedAt,
    })),
  }
}

const jamRoute: FastifyPluginAsync = async (fastify) => {
  async function loadActiveSession(id: string): Promise<SessionWithParticipants | null> {
    return fastify.prisma.jamSession.findFirst({
      where: { id, endedAt: null },
      ...sessionWithParticipants,
    })
  }

  /** Loads a session the caller is an active (non-left) participant of, or
   * sends 404 and returns null — same "don't reveal whether it exists"
   * shape as every other owned-resource lookup in this API. */
  async function requireParticipant(
    request: FastifyRequest,
    id: string,
  ): Promise<SessionWithParticipants | null> {
    const session = await loadActiveSession(id)
    if (!session) return null
    const isParticipant = session.participants.some((p) => p.userId === request.sessionUser!.id)
    return isParticipant ? session : null
  }

  // POST /api/v1/jam — start a jam from one of your own or a public playlist.
  fastify.post(
    '/api/v1/jam',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['jam'],
        summary: 'Start a Tahti Jam session from a playlist',
        description:
          'Creates a jam from one of your own or a public playlist. Answers 201. JSON body is validated in the handler, not by Fastify AJV.',
        body: openApiBody(CreateJamSessionSchema, 'CreateJamSession'),
        response: openApiResponses([
          { status: 201, schema: JamSessionViewSchema, name: 'JamSessionView' },
        ]),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const parsed = CreateJamSessionSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }

      const collection = await fastify.prisma.collection.findUnique({
        where: { slug: parsed.data.collectionSlug },
        select: { id: true, isPublic: true, userId: true },
      })
      if (!collection || (!collection.isPublic && collection.userId !== user.id)) {
        return reply.status(404).send({ error: 'Playlist not found' })
      }

      let code = generateJamCode()
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const clash = await fastify.prisma.jamSession.findUnique({ where: { code } })
        if (!clash) break
        code = generateJamCode()
      }

      // A host who closed the tab never ended their last jam. Starting a new
      // one closes those, so old links stop working and guests are told.
      const stale = await fastify.prisma.jamSession.findMany({
        where: { hostUserId: user.id, endedAt: null },
        select: { id: true },
      })
      if (stale.length > 0) {
        await fastify.prisma.jamSession.updateMany({
          where: { id: { in: stale.map((s) => s.id) }, endedAt: null },
          data: { endedAt: new Date(), isPlaying: false },
        })
        for (const old of stale) void publishToJam(old.id, { type: 'ended' })
      }

      const session = await fastify.prisma.jamSession.create({
        data: {
          hostUserId: user.id,
          collectionId: collection.id,
          code,
          participants: {
            create: { userId: user.id, role: 'HOST', canControl: true },
          },
        },
        ...sessionWithParticipants,
      })

      return reply.status(201).send(serialize(session))
    },
  )

  // POST /api/v1/jam/:code/join — idempotent: revisiting your own join link
  // (or the host opening it) just returns the current session.
  fastify.post(
    '/api/v1/jam/:code/join',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['jam'],
        summary: 'Join a Tahti Jam session by its code',
        description:
          'Idempotent: revisiting your own join link (or the host opening it) returns the current session as 200.',
        response: openApiResponse(JamSessionViewSchema, 'JamSessionView'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const { code } = request.params as { code: string }

      const session = await fastify.prisma.jamSession.findFirst({
        where: { code: code.toUpperCase(), endedAt: null },
        ...sessionWithParticipants,
      })
      if (!session) return reply.status(404).send({ error: 'Jam not found' })
      // A block either way keeps the two out of each other's jams; it answers
      // like a wrong code so the block is not announced.
      if (
        session.hostUserId !== user.id &&
        (await isBlockedEitherWay(fastify.prisma, session.hostUserId, user.id))
      ) {
        return reply.status(404).send({ error: 'Jam not found' })
      }

      const already = session.participants.some((p) => p.userId === user.id)
      if (!already) {
        const earlier = await fastify.prisma.jamParticipant.findUnique({
          where: { sessionId_userId: { sessionId: session.id, userId: user.id } },
          select: { removedAt: true },
        })
        if (earlier?.removedAt) return reply.status(404).send({ error: 'Jam not found' })
        await fastify.prisma.jamParticipant.upsert({
          where: { sessionId_userId: { sessionId: session.id, userId: user.id } },
          create: { sessionId: session.id, userId: user.id, role: 'GUEST', canControl: false },
          // Rejoining after having left earlier: welcome back, same seat.
          update: { leftAt: null, canControl: false },
        })
      }

      const fresh = await loadActiveSession(session.id)
      const view = serialize(fresh!)
      void publishToJam(session.id, { type: 'state', session: view })
      return reply.send(view)
    },
  )

  // GET /api/v1/jam/:id — current snapshot, for the initial page load before
  // the SSE connection opens (and for reconnects).
  fastify.get(
    '/api/v1/jam/:id',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['jam'],
        summary: 'Jam session snapshot',
        description:
          'Current session for the initial page load before the SSE connection opens, and for reconnects.',
        response: openApiResponse(JamSessionViewSchema, 'JamSessionView'),
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      const session = await requireParticipant(request, id)
      if (!session) return reply.status(404).send({ error: 'Jam not found' })
      return reply.send(serialize(session))
    },
  )

  // GET /api/v1/jam/:id/events — SSE stream of session state, pushed
  // whenever playback or the participant list changes.
  fastify.get(
    '/api/v1/jam/:id/events',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['jam'],
        summary: 'Jam session event stream',
        description:
          'SSE (`text/event-stream`) of `{ type: "state", session }` and `{ type: "ended" }`. Answers 200. The stream closes after ended, leave, or remove.',
        response: {
          200: { type: 'string', description: 'text/event-stream' },
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      const session = await requireParticipant(request, id)
      if (!session) return reply.status(404).send({ error: 'Jam not found' })

      reply.hijack()
      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      })
      reply.raw.write(`data: ${JSON.stringify({ type: 'state', session: serialize(session) })}\n\n`)

      // A listener who left or was removed, and everyone once the jam ends,
      // gets that last event and then the stream closes. Before, it stayed
      // open and kept sending them what the host played.
      const listenerId = request.sessionUser!.id
      let unsubscribe: (() => void) | null = null
      let keepAlive: NodeJS.Timeout | null = null
      let closed = false
      const close = () => {
        if (closed) return
        closed = true
        if (keepAlive) clearInterval(keepAlive)
        unsubscribe?.()
        reply.raw.end()
      }
      const send = (event: JamEvent) => {
        if (closed) return
        reply.raw.write(`data: ${JSON.stringify(event)}\n\n`)
        if (isLastJamEventFor(event, listenerId)) close()
      }

      unsubscribe = await subscribeToJam(id, send)
      if (closed) unsubscribe()
      const settled = await loadActiveSession(id)
      if (settled) send({ type: 'state', session: serialize(settled) })
      else send({ type: 'ended' })
      if (!closed) keepAlive = setInterval(() => reply.raw.write(': ping\n\n'), 20_000)
      request.raw.on('close', close)
    },
  )

  // POST /api/v1/jam/:id/state — the host, or a guest the host has given
  // control, reports current playback.
  fastify.post(
    '/api/v1/jam/:id/state',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['jam'],
        summary: 'Report jam playback state',
        description:
          'The host, or a guest the host has given control, reports current playback. JSON body is validated in the handler, not by Fastify AJV.',
        body: openApiBody(JamStateUpdateSchema, 'JamStateUpdate'),
        response: openApiResponse(JamSessionViewSchema, 'JamSessionView'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const { id } = request.params as { id: string }
      const parsed = JamStateUpdateSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }

      const existing = await loadActiveSession(id)
      if (!existing) return reply.status(404).send({ error: 'Jam not found' })
      const caller = existing.participants.find((p) => p.userId === user.id)
      if (existing.hostUserId !== user.id && !caller?.canControl) {
        return reply.status(403).send({ error: 'Only the host can change playback in this jam' })
      }

      const session = await fastify.prisma.jamSession.update({
        where: { id },
        data: {
          isPlaying: parsed.data.isPlaying,
          currentTrackJson: parsed.data.currentTrack ?? Prisma.JsonNull,
          positionSec: parsed.data.positionSec,
          positionUpdatedAt: new Date(),
        },
        ...sessionWithParticipants,
      })

      const view = serialize(session)
      void publishToJam(id, { type: 'state', session: view })
      return reply.send(view)
    },
  )

  // PATCH /api/v1/jam/:id/participants/:userId — host-only: gives a guest
  // control of playback, or takes it back.
  fastify.patch(
    '/api/v1/jam/:id/participants/:userId',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['jam'],
        summary: 'Let a Tahti Jam guest control playback',
        body: openApiBody(JamParticipantControlUpdateSchema, 'JamParticipantControlUpdate'),
        response: openApiResponse(JamSessionViewSchema, 'JamSessionView'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const { id, userId } = request.params as { id: string; userId: string }
      const parsed = JamParticipantControlUpdateSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }

      const session = await requireParticipant(request, id)
      if (!session) return reply.status(404).send({ error: 'Jam not found' })
      if (session.hostUserId !== user.id) {
        return reply.status(403).send({ error: 'Only the host can change who controls this jam' })
      }
      if (userId === session.hostUserId) {
        return reply.status(400).send({ error: 'The host always controls the jam' })
      }
      const target = session.participants.find((p) => p.userId === userId)
      if (!target) return reply.status(404).send({ error: 'Not in this jam' })

      await fastify.prisma.jamParticipant.update({
        where: { id: target.id },
        data: { canControl: parsed.data.canControl },
      })

      const fresh = await loadActiveSession(id)
      const view = serialize(fresh!)
      void publishToJam(id, { type: 'state', session: view })
      return reply.send(view)
    },
  )

  // POST /api/v1/jam/:id/leave — self-removal; the host leaving does not end
  // the session (use DELETE for that) so a flaky connection doesn't kill a
  // jam everyone else is still enjoying.
  fastify.delete(
    '/api/v1/jam/:id/participants/:userId',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['jam'],
        summary: 'Remove a guest from a Tahti Jam',
        response: openApiResponse(JamSessionViewSchema, 'JamSessionView'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const { id, userId } = request.params as { id: string; userId: string }

      const session = await requireParticipant(request, id)
      if (!session) return reply.status(404).send({ error: 'Jam not found' })
      if (session.hostUserId !== user.id) {
        return reply.status(403).send({ error: 'Only the host can remove someone from this jam' })
      }
      if (userId === session.hostUserId) {
        return reply.status(400).send({ error: 'The host cannot be removed from the jam' })
      }
      const target = session.participants.find((p) => p.userId === userId)
      if (!target) return reply.status(404).send({ error: 'Not in this jam' })

      const now = new Date()
      await fastify.prisma.jamParticipant.update({
        where: { id: target.id },
        data: { leftAt: now, removedAt: now, canControl: false },
      })

      const fresh = await loadActiveSession(id)
      const view = serialize(fresh!)
      void publishToJam(id, { type: 'state', session: view })
      return reply.send(view)
    },
  )

  fastify.post(
    '/api/v1/jam/:id/leave',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['jam'],
        summary: 'Leave a Tahti Jam',
        description:
          'Self-removal. Answers 204. The host leaving ends the session so it is not left with nobody in charge.',
        response: openApiNoContentResponse(),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const { id } = request.params as { id: string }

      const participant = await fastify.prisma.jamParticipant.findUnique({
        where: { sessionId_userId: { sessionId: id, userId: user.id } },
      })
      if (!participant || participant.leftAt)
        return reply.status(404).send({ error: 'Not in this jam' })

      // Control is given to someone who is there. It does not wait for them.
      await fastify.prisma.jamParticipant.update({
        where: { id: participant.id },
        data: { leftAt: new Date(), ...(participant.role === 'HOST' ? {} : { canControl: false }) },
      })

      // Nobody else can end a jam or hand out control, so a jam the host
      // walks out of would stay open with no one in charge. It ends instead.
      if (participant.role === 'HOST') {
        const ended = await fastify.prisma.jamSession.updateMany({
          where: { id, endedAt: null },
          data: { endedAt: new Date(), isPlaying: false },
        })
        if (ended.count > 0) void publishToJam(id, { type: 'ended' })
        return reply.status(204).send()
      }

      const fresh = await loadActiveSession(id)
      if (fresh) void publishToJam(id, { type: 'state', session: serialize(fresh) })
      return reply.status(204).send()
    },
  )

  // DELETE /api/v1/jam/:id — host-only: ends the session for everyone.
  fastify.delete(
    '/api/v1/jam/:id',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['jam'],
        summary: 'End a Tahti Jam',
        description: 'Host-only: ends the session for everyone. Answers 204.',
        response: openApiNoContentResponse(),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const { id } = request.params as { id: string }

      const session = await loadActiveSession(id)
      if (!session) return reply.status(404).send({ error: 'Jam not found' })
      if (session.hostUserId !== user.id) {
        return reply.status(403).send({ error: 'Only the host can end this jam' })
      }

      await fastify.prisma.jamSession.update({ where: { id }, data: { endedAt: new Date() } })
      void publishToJam(id, { type: 'ended' })
      return reply.status(204).send()
    },
  )
}

export default jamRoute
