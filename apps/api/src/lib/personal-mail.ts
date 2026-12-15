// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { randomBytes } from 'node:crypto'
import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'
import MailComposer from 'nodemailer/lib/mail-composer/index.js'
import {
  SUPPORT_MAIL_ALIASES,
  type AdminMailMessageDetail,
  type AdminMailMessageRow,
  type PersonalMailBlock,
  type PersonalMailFolder,
} from '@tahti/shared'
import { config } from '../config.js'
import { sendMail } from './email.js'
import { getRedisClient } from './redis.js'
import { decryptStreamKey, encryptStreamKey } from './stream-key-enc.js'
import { addressList, asIso, snippetOf } from './support-imap.js'

const RESERVED_LOCAL_PARTS = new Set([
  ...SUPPORT_MAIL_ALIASES.map((address) => address.split('@')[0]!),
  'abuse',
  'billing',
  'bounce',
  'bounces',
  'contact',
  'dmarc',
  'hostmaster',
  'jani',
  'mailer-daemon',
  'no-reply',
  'noreply',
  'postmaster',
  'root',
  'security',
  'support-desk',
  'webmaster',
])

const LOCAL_PART = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/

export type PersonalMailUser = {
  username: string
  isBoard: boolean
  hasChannel: boolean
  personalMailAt: Date | null
  personalMailPassEnc: string | null
}

export function personalMailAvailable(): boolean {
  const { provisionUrl, provisionToken } = config.email.personal
  return Boolean(provisionUrl && provisionToken && config.email.imap.host)
}

export function personalMailAddress(username: string): string {
  return `${username.toLowerCase()}@${config.email.personal.domain}`
}

/** Artists with a channel and board members; reserved and odd names never. */
export function personalMailBlock(user: PersonalMailUser): PersonalMailBlock | null {
  if (!user.isBoard && !user.hasChannel) return 'not-eligible'
  const local = user.username.toLowerCase()
  if (!LOCAL_PART.test(local) || RESERVED_LOCAL_PARTS.has(local)) return 'reserved-name'
  return null
}

export class PersonalMailError extends Error {
  constructor(
    readonly code: 'exists' | 'unreachable' | 'limit',
    message: string,
  ) {
    super(message)
  }
}

/** Asks the mailserver's provisioner for the mailbox; returns its password,
 * encrypted for storage. */
export async function provisionPersonalMailbox(address: string): Promise<string> {
  const { provisionUrl, provisionToken } = config.email.personal
  const password = randomBytes(24).toString('base64url')
  let res: Response
  try {
    res = await fetch(`${provisionUrl.replace(/\/$/, '')}/mailboxes`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${provisionToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ address, password }),
      signal: AbortSignal.timeout(20_000),
    })
  } catch (err) {
    throw new PersonalMailError('unreachable', `Mail provisioner unreachable: ${String(err)}`)
  }
  if (res.status === 409) throw new PersonalMailError('exists', 'Mailbox already exists')
  if (!res.ok) throw new PersonalMailError('unreachable', `Mail provisioner said ${res.status}`)
  return encryptStreamKey(password)
}

const IMAP_FOLDER: Record<PersonalMailFolder, string> = { inbox: 'INBOX', sent: 'Sent' }

async function withMailbox<T>(
  address: string,
  passEnc: string,
  folder: PersonalMailFolder,
  fn: (client: ImapFlow, path: string) => Promise<T>,
): Promise<T> {
  const { host, port, tls, servername } = config.email.imap
  const client = new ImapFlow({
    host,
    port,
    secure: tls,
    ...(servername ? { servername, tls: { servername } } : {}),
    auth: { user: address, pass: decryptStreamKey(passEnc) },
    logger: false,
  })
  await client.connect()
  try {
    const path = IMAP_FOLDER[folder]
    if (folder === 'sent') {
      const existing = await client.list()
      if (!existing.some((box) => box.path === path)) await client.mailboxCreate(path)
    }
    const lock = await client.getMailboxLock(path)
    try {
      return await fn(client, path)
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

export async function personalMailCounts(
  address: string,
  passEnc: string,
): Promise<{ unseen: number; total: number }> {
  return withMailbox(address, passEnc, 'inbox', async (client) => {
    const status = await client.status('INBOX', { messages: true, unseen: true })
    if (!status) return { unseen: 0, total: 0 }
    return { unseen: status.unseen ?? 0, total: status.messages ?? 0 }
  })
}

export async function listPersonalMail(
  address: string,
  passEnc: string,
  opts: { folder: PersonalMailFolder; limit: number; offset: number },
): Promise<{ messages: AdminMailMessageRow[]; total: number }> {
  return withMailbox(address, passEnc, opts.folder, async (client) => {
    const total = client.mailbox && typeof client.mailbox !== 'boolean' ? client.mailbox.exists : 0
    if (total === 0 || opts.offset >= total) return { messages: [], total }
    const end = total - opts.offset
    const start = Math.max(1, end - opts.limit + 1)
    const messages: AdminMailMessageRow[] = []
    for await (const msg of client.fetch(`${start}:${end}`, {
      uid: true,
      flags: true,
      envelope: true,
    })) {
      const subject = msg.envelope?.subject || '(no subject)'
      messages.push({
        uid: msg.uid,
        subject,
        from: addressList(msg.envelope?.from),
        to: addressList(msg.envelope?.to),
        date: asIso(msg.envelope?.date),
        seen: Boolean(msg.flags?.has('\\Seen')),
        snippet: snippetOf(subject),
      })
    }
    messages.sort((a, b) => b.uid - a.uid)
    return { messages, total }
  })
}

/** Reads one message and marks it seen, as opening it in a mail app would. */
export async function readPersonalMail(
  address: string,
  passEnc: string,
  folder: PersonalMailFolder,
  uid: number,
): Promise<AdminMailMessageDetail | null> {
  return withMailbox(address, passEnc, folder, async (client) => {
    const msg = await client.fetchOne(
      String(uid),
      { uid: true, flags: true, envelope: true, source: true },
      { uid: true },
    )
    if (!msg || !msg.source) return null
    if (!msg.flags?.has('\\Seen')) {
      await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true })
    }
    const parsed = await simpleParser(msg.source)
    return {
      uid: msg.uid,
      subject: parsed.subject || msg.envelope?.subject || '(no subject)',
      from: addressList(parsed.from) || addressList(msg.envelope?.from),
      to: addressList(parsed.to) || addressList(msg.envelope?.to),
      date: asIso(parsed.date ?? msg.envelope?.date),
      seen: true,
      text: parsed.text ?? '',
      html: typeof parsed.html === 'string' ? parsed.html : null,
      messageId: parsed.messageId ?? null,
    }
  })
}

/** Counts a send against the per-user daily limit; fails open without Redis. */
async function takeDailySend(address: string): Promise<boolean> {
  const redis = await getRedisClient()
  if (!redis) return true
  const key = `personal-mail:sent:${address}:${new Date().toISOString().slice(0, 10)}`
  const count = await redis.incr(key)
  if (count === 1) await redis.expire(key, 60 * 60 * 26)
  return count <= config.email.personal.dailySendLimit
}

export function extractAddress(header: string): string | null {
  const match = /<([^>]+)>/.exec(header)
  if (match?.[1]) return match[1].trim()
  const bare = header.trim()
  return bare.includes('@') ? bare : null
}

/** Sends from username@tahti.live through the API's SMTP relay and keeps a
 * copy in the mailbox's Sent folder. */
export async function sendPersonalMail(opts: {
  address: string
  passEnc: string
  fromName: string
  to: string
  subject: string
  text: string
  inReplyTo?: string | null
}): Promise<void> {
  if (!(await takeDailySend(opts.address))) {
    throw new PersonalMailError('limit', 'Daily sending limit reached')
  }
  const from = `${opts.fromName.replace(/["<>\r\n]/g, '')} <${opts.address}>`
  const headers = opts.inReplyTo
    ? { 'In-Reply-To': opts.inReplyTo, References: opts.inReplyTo }
    : undefined
  await sendMail({ to: opts.to, subject: opts.subject, text: opts.text, from, headers })
  const raw = await new MailComposer({
    from,
    to: opts.to,
    subject: opts.subject,
    text: opts.text,
    headers,
    date: new Date(),
  })
    .compile()
    .build()
  await withMailbox(opts.address, opts.passEnc, 'sent', async (client, path) => {
    await client.append(path, raw, ['\\Seen'])
  })
}
