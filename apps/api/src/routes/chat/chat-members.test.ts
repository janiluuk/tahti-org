// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect } from 'vitest'
import { chatMembersFromPresence, CHAT_MEMBER_LIST_LIMIT } from './chat-members.js'

describe('chatMembersFromPresence', () => {
  it('returns no members for an empty or missing presence', () => {
    expect(chatMembersFromPresence(undefined)).toEqual({ members: [], count: 0 })
    expect(chatMembersFromPresence({})).toEqual({ members: [], count: 0 })
  })

  it('strips the fingerprint and never lists viewer-only connections', () => {
    const result = chatMembersFromPresence({
      a: { user: 'Mira#abc123', conn_info: { supporter: true, countryCode: 'FI' } },
      b: { user: 'viewer#def456', conn_info: null },
    })
    expect(result.count).toBe(1)
    expect(result.members).toEqual([
      { handle: 'Mira', supporter: true, countryCode: 'FI', channelRole: null },
    ])
    expect(JSON.stringify(result)).not.toContain('abc123')
  })

  it('merges one handle connected from several tabs and sorts owner first', () => {
    const result = chatMembersFromPresence({
      a: { user: 'zed#1', conn_info: {} },
      b: { user: 'Owner#2', conn_info: { channelRole: 'owner' } },
      c: { user: 'zed#3', conn_info: { supporter: true } },
      d: { user: 'Mod#4', conn_info: { channelRole: 'moderator' } },
    })
    expect(result.count).toBe(3)
    expect(result.members.map((m) => m.handle)).toEqual(['Owner', 'Mod', 'zed'])
    expect(result.members[2]).toMatchObject({ supporter: true, channelRole: null })
  })

  it('caps the list but reports the full count', () => {
    const presence: Record<string, { user: string }> = {}
    for (let i = 0; i < CHAT_MEMBER_LIST_LIMIT + 5; i += 1) {
      presence[`c${i}`] = { user: `user${String(i).padStart(3, '0')}#x` }
    }
    const result = chatMembersFromPresence(presence)
    expect(result.members).toHaveLength(CHAT_MEMBER_LIST_LIMIT)
    expect(result.count).toBe(CHAT_MEMBER_LIST_LIMIT + 5)
  })
})
