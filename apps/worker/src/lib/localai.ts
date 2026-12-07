// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { AiDjChatMessage, AiDjLanguage } from '@tahti/shared'

// LocalAI (OpenAI-compatible) on the LAN GPU hosts. AI_DJ_LOCALAI_HOSTS is a
// comma-separated list; the first host is tried first and the rest are fallbacks.

const DEFAULT_PORT = 8181

export function parseLocalAiHosts(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean)
    .map((h) => {
      const withScheme = /^https?:\/\//i.test(h) ? h : `http://${h}`
      const url = new URL(withScheme)
      if (!url.port && !/^https?:\/\/[^/]+:\d+/i.test(withScheme)) url.port = String(DEFAULT_PORT)
      return url.origin
    })
}

export interface LocalAiConfig {
  hosts: string[]
  chatModel: string
  voices: Record<AiDjLanguage, string>
  timeoutMs: number
}

export function localAiConfigFromEnv(env: NodeJS.ProcessEnv = process.env): LocalAiConfig {
  return {
    hosts: parseLocalAiHosts(env.AI_DJ_LOCALAI_HOSTS),
    chatModel: env.AI_DJ_CHAT_MODEL || 'qwen3.5-9b',
    voices: {
      en: env.AI_DJ_VOICE_EN || 'voice-en_US-john-medium',
      fi: env.AI_DJ_VOICE_FI || 'voice-fi-harri-low',
    },
    timeoutMs: Number(env.AI_DJ_TIMEOUT_MS) > 0 ? Number(env.AI_DJ_TIMEOUT_MS) : 60_000,
  }
}

type FetchLike = typeof fetch

async function withFailover<T>(hosts: string[], attempt: (host: string) => Promise<T>): Promise<T> {
  if (hosts.length === 0) throw new Error('AI_DJ_LOCALAI_HOSTS is not set')
  let lastError: unknown
  for (const host of hosts) {
    try {
      return await attempt(host)
    } catch (error) {
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

export function createLocalAiClient(config: LocalAiConfig, fetchImpl: FetchLike = fetch) {
  async function post(host: string, path: string, body: unknown): Promise<Response> {
    const res = await fetchImpl(`${host}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(config.timeoutMs),
    })
    if (!res.ok) throw new Error(`LocalAI ${path} on ${host}: HTTP ${res.status}`)
    return res
  }

  return {
    configured: config.hosts.length > 0,

    async chat(messages: AiDjChatMessage[]): Promise<string> {
      return withFailover(config.hosts, async (host) => {
        const res = await post(host, '/v1/chat/completions', {
          model: config.chatModel,
          messages,
          temperature: 0.6,
          response_format: { type: 'json_object' },
        })
        const json = (await res.json()) as {
          choices?: { message?: { content?: string } }[]
        }
        const content = json.choices?.[0]?.message?.content
        if (typeof content !== 'string') throw new Error(`LocalAI chat on ${host}: empty reply`)
        return content
      })
    },

    async speech(text: string, language: AiDjLanguage): Promise<Buffer> {
      return withFailover(config.hosts, async (host) => {
        const res = await post(host, '/v1/audio/speech', {
          model: config.voices[language],
          input: text,
          response_format: 'wav',
        })
        const bytes = Buffer.from(await res.arrayBuffer())
        if (bytes.length < 1000) throw new Error(`LocalAI speech on ${host}: empty audio`)
        return bytes
      })
    },
  }
}

export type LocalAiClient = ReturnType<typeof createLocalAiClient>
