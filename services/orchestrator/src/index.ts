// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { prisma } from '@tahti/db'
import Fastify from 'fastify'
import { broadcastSessionLogFields } from '@tahti/shared'
import {
  spawnChannel,
  stopChannel,
  stopLiquidsoapContainer,
  spawnLiquidsoapContainer,
  getActiveChannels,
  getContainerNameForChannel,
  getRtmpTargetStatuses,
  reconcileActiveChannelsOnBoot,
} from './liquidsoap.js'
import { getActiveRecorders } from './recorder.js'
import { getActiveEdgeEncoders } from './edge-encoder.js'
import { startNowPlayingSync } from './now-playing-sync.js'
import { cleanupOrphanedSidecars } from './sidecar-cleanup.js'
import { restartDiscordBotContainer, DiscordBotNotRunningError } from './discord-bot.js'
import {
  LIQUIDSOAP_SKIP_COMMAND,
  LIQUIDSOAP_RELOAD_COMMAND,
  LIQUIDSOAP_PAUSE_COMMAND,
  LIQUIDSOAP_RESUME_COMMAND,
  liquidsoapJumpQueuePushCommand,
  sendLiquidsoapTelnetCommand,
} from './liquidsoap-shutdown.js'

const PORT = parseInt(process.env.PORT ?? '3003', 10)
const INTERNAL_SECRET = process.env.INTERNAL_SECRET ?? 'dev-internal-secret-change-in-prod'

const fastify = Fastify({ logger: true })

// Operational routes require the internal Bearer secret (/health is public liveness).
fastify.addHook('preHandler', async (request, reply) => {
  if (request.routerPath === '/health') return
  const auth = (request.headers['authorization'] as string | undefined) ?? ''
  if (auth !== `Bearer ${INTERNAL_SECRET}`) {
    return reply.status(401).send({ error: 'Unauthorized' })
  }
})

fastify.get('/health', async () => ({
  ok: true,
  channels: getActiveChannels(),
  edgeEncoders: getActiveEdgeEncoders(),
  recorders: getActiveRecorders(),
}))

// Spawn (or ensure running) the Liquidsoap container for a channel
fastify.post('/spawn', async (request, reply) => {
  const { channelId, slug, broadcastId, template } = request.body as {
    channelId: string
    slug: string
    broadcastId: string
    template?: 'channel' | 'rotation'
  }

  if (!channelId || !slug) {
    return reply.status(400).send({ error: 'channelId and slug required' })
  }

  await spawnChannel(channelId, slug, broadcastId, template ?? 'channel')
  request.log.info(
    broadcastSessionLogFields({ broadcastId, channelId, slug }),
    'liquidsoap spawned',
  )
  return reply.send({ ok: true })
})

// Stop the Liquidsoap container for a channel
fastify.post('/stop', async (request, reply) => {
  const { channelId } = request.body as { channelId: string }
  if (!channelId) return reply.status(400).send({ error: 'channelId required' })

  await stopChannel(channelId)
  return reply.send({ ok: true })
})

// STREAM-005: restart Liquidsoap after stale HLS segments (watchdog)
fastify.post('/restart', async (request, reply) => {
  const { channelId, slug, broadcastId, template } = request.body as {
    channelId: string
    slug: string
    broadcastId: string
    template?: 'channel' | 'rotation'
  }
  if (!channelId || !slug || !broadcastId) {
    return reply.status(400).send({ error: 'channelId, slug, and broadcastId required' })
  }

  await stopLiquidsoapContainer(channelId)

  const broadcast = await prisma.broadcast.findUnique({
    where: { id: broadcastId },
    select: { source: true },
  })
  await spawnLiquidsoapContainer(
    channelId,
    slug,
    broadcastId,
    broadcast?.source ?? 'ICECAST',
    template ?? 'channel',
  )
  request.log.info(
    broadcastSessionLogFields({ broadcastId, channelId, slug }),
    'liquidsoap restarted (edge encoder + recorder sidecars kept running)',
  )
  return reply.send({ ok: true, restarted: true })
})

// Manage panel transport controls — all no-op with a 404 when the channel
// has no running Liquidsoap process (offline channels have nothing to control).
async function withChannelContainer(
  channelId: string,
  reply: { status: (code: number) => { send: (body: unknown) => unknown } },
  fn: (containerName: string) => Promise<void>,
): Promise<unknown> {
  const containerName = getContainerNameForChannel(channelId)
  if (!containerName) {
    return reply.status(404).send({ error: 'Channel is not currently running' })
  }
  await fn(containerName)
  return undefined
}

fastify.post('/skip', async (request, reply) => {
  const { channelId } = request.body as { channelId: string }
  if (!channelId) return reply.status(400).send({ error: 'channelId required' })

  const early = await withChannelContainer(channelId, reply, async (containerName) => {
    await sendLiquidsoapTelnetCommand(containerName, LIQUIDSOAP_SKIP_COMMAND)
  })
  if (early !== undefined) return early
  return reply.send({ ok: true })
})

// Listening party start and end: switch the rotation to the freshly built
// playlist right away (reload, then skip to its first, time-synced entry).
fastify.post('/reload-rotation', async (request, reply) => {
  const { channelId } = request.body as { channelId: string }
  if (!channelId) return reply.status(400).send({ error: 'channelId required' })

  const early = await withChannelContainer(channelId, reply, async (containerName) => {
    await sendLiquidsoapTelnetCommand(containerName, LIQUIDSOAP_RELOAD_COMMAND)
    await sendLiquidsoapTelnetCommand(containerName, LIQUIDSOAP_SKIP_COMMAND)
  })
  if (early !== undefined) return early
  return reply.send({ ok: true })
})

fastify.post('/previous', async (request, reply) => {
  const { channelId, url } = request.body as { channelId: string; url: string }
  if (!channelId || !url) return reply.status(400).send({ error: 'channelId and url required' })

  const early = await withChannelContainer(channelId, reply, async (containerName) => {
    await sendLiquidsoapTelnetCommand(containerName, liquidsoapJumpQueuePushCommand(url))
  })
  if (early !== undefined) return early
  return reply.send({ ok: true })
})

fastify.post('/pause', async (request, reply) => {
  const { channelId } = request.body as { channelId: string }
  if (!channelId) return reply.status(400).send({ error: 'channelId required' })

  const early = await withChannelContainer(channelId, reply, async (containerName) => {
    await sendLiquidsoapTelnetCommand(containerName, LIQUIDSOAP_PAUSE_COMMAND)
  })
  if (early !== undefined) return early
  return reply.send({ ok: true })
})

fastify.post('/resume', async (request, reply) => {
  const { channelId } = request.body as { channelId: string }
  if (!channelId) return reply.status(400).send({ error: 'channelId required' })

  const early = await withChannelContainer(channelId, reply, async (containerName) => {
    await sendLiquidsoapTelnetCommand(containerName, LIQUIDSOAP_RESUME_COMMAND)
  })
  if (early !== undefined) return early
  return reply.send({ ok: true })
})

// Restart the radio-discord-bot Compose service (e.g. after a board admin
// updates its Client ID/token — the bot only reads credentials at startup).
fastify.post('/restart-discord-bot', async (request, reply) => {
  try {
    const result = await restartDiscordBotContainer()
    request.log.info({ container: result.container }, 'discord bot container restarted')
    return reply.send({ ok: true, container: result.container })
  } catch (err) {
    if (err instanceof DiscordBotNotRunningError) {
      return reply.status(404).send({ error: err.message })
    }
    request.log.error({ err }, 'discord bot restart failed')
    return reply.status(500).send({ error: 'docker restart failed' })
  }
})

// Sweep orphaned recorder/fingerprint sidecar containers — see sidecar-cleanup.ts
// for why the in-memory activeRecorders/activeFingerprintIngest maps alone
// can't be trusted to catch these. Called by the worker's sidecar-cleanup cron.
fastify.post('/cleanup-sidecars', async (_request, reply) => {
  const result = await cleanupOrphanedSidecars(prisma)
  return reply.send({ ok: true, ...result })
})

// Manage panel multistream status — log-scan based, see getRtmpTargetStatuses.
fastify.post('/rtmp-status', async (request, reply) => {
  const { channelId, targetIds } = request.body as { channelId: string; targetIds: string[] }
  if (!channelId || !Array.isArray(targetIds)) {
    return reply.status(400).send({ error: 'channelId and targetIds required' })
  }
  const statuses = await getRtmpTargetStatuses(channelId, targetIds)
  return reply.send({ statuses })
})

await reconcileActiveChannelsOnBoot()
startNowPlayingSync()

await fastify.listen({ port: PORT, host: '0.0.0.0' })
