// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'
import type { AdminMailMessageDetail, AdminMailMessageRow } from '@tahti/shared'
import { config } from '../config.js'

export function supportImapConfigured(): boolean {
  const { host, user, pass } = config.email.imap
  return Boolean(host && user && pass)
}

async function withImap<T>(fn: (client: ImapFlow) => Promise<T>): Promise<T> {
  const { host, port, user, pass, tls, servername } = config.email.imap
  if (!host || !user || !pass) {
    throw new Error('Support IMAP is not configured')
  }
  const client = new ImapFlow({
    host,
    port,
    secure: tls,
    ...(servername ? { servername, tls: { servername } } : {}),
    auth: { user, pass },
    logger: false,
  })
  await client.connect()
  try {
    const lock = await client.getMailboxLock('INBOX')
    try {
      return await fn(client)
    } finally {
      lock.release()
    }
  } finally {
    try {
      await client.logout()
    } catch {
      client.close()
    }
  }
}

export function addressList(value: unknown): string {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    return value
      .map((entry) => {
        if (!entry || typeof entry !== 'object') return String(entry)
        const row = entry as { name?: string; address?: string }
        if (row.name && row.address) return `${row.name} <${row.address}>`
        return row.address ?? row.name ?? ''
      })
      .filter(Boolean)
      .join(', ')
  }
  if (typeof value === 'object') {
    const row = value as { text?: string; value?: unknown }
    if (typeof row.text === 'string') return row.text
    return addressList(row.value)
  }
  return String(value)
}

export function snippetOf(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 160)
}

export function asIso(value: string | Date | undefined | null): string {
  if (!value) return new Date().toISOString()
  if (value instanceof Date) return value.toISOString()
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString()
}

export async function supportImapStatus(): Promise<{ unseen: number; total: number }> {
  return withImap(async (client) => {
    const status = await client.status('INBOX', { messages: true, unseen: true })
    if (!status) return { unseen: 0, total: 0 }
    return {
      unseen: status.unseen ?? 0,
      total: status.messages ?? 0,
    }
  })
}

export async function listSupportMail(opts: {
  limit: number
  offset: number
}): Promise<{ messages: AdminMailMessageRow[]; total: number }> {
  return withImap(async (client) => {
    const total = client.mailbox && typeof client.mailbox !== 'boolean' ? client.mailbox.exists : 0
    if (total === 0) return { messages: [], total: 0 }

    const end = Math.max(1, total - opts.offset)
    const start = Math.max(1, end - opts.limit + 1)
    const messages: AdminMailMessageRow[] = []

    for await (const msg of client.fetch(`${start}:${end}`, {
      uid: true,
      flags: true,
      envelope: true,
    })) {
      const from = addressList(msg.envelope?.from)
      const to = addressList(msg.envelope?.to)
      const subject = msg.envelope?.subject || '(no subject)'
      messages.push({
        uid: msg.uid,
        subject,
        from,
        to,
        date: asIso(msg.envelope?.date),
        seen: Boolean(msg.flags?.has('\\Seen')),
        snippet: snippetOf(subject),
      })
    }

    messages.sort((a, b) => b.uid - a.uid)
    return { messages, total }
  })
}

export async function getSupportMail(uid: number): Promise<AdminMailMessageDetail | null> {
  return withImap(async (client) => {
    const msg = await client.fetchOne(
      String(uid),
      {
        uid: true,
        flags: true,
        envelope: true,
        source: true,
      },
      { uid: true },
    )
    if (!msg || !msg.source) return null
    const parsed = await simpleParser(msg.source)
    return {
      uid: msg.uid,
      subject: parsed.subject || msg.envelope?.subject || '(no subject)',
      from: addressList(parsed.from) || addressList(msg.envelope?.from),
      to: addressList(parsed.to) || addressList(msg.envelope?.to),
      date: asIso(parsed.date ?? msg.envelope?.date),
      seen: Boolean(msg.flags?.has('\\Seen')),
      text: parsed.text ?? '',
      html: typeof parsed.html === 'string' ? parsed.html : null,
      messageId: parsed.messageId ?? null,
    }
  })
}

export async function markSupportMailSeen(uid: number): Promise<boolean> {
  return withImap(async (client) => {
    const result = await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true })
    return Boolean(result)
  })
}
