// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

// Shared builders for the e2e seed scenarios run by `scripts/seed-e2e.ts`.
// Field values are part of the fixture contract: the e2e journeys assert on
// usernames, passwords and stream keys, so keep them stable.

import { hashPassword } from '../../src/lib/password.js'

export interface SeedAccount {
  email: string
  username: string
  displayName: string
}

export interface SeedChannelData {
  slug: string
  liveSourceMount: string
  liveSourcePass: string
  liveSourcePassHash: string
  rtmpStreamKey: string
  rtmpStreamKeyHash: string
  state: 'OFFLINE'
}

/** Channel row for a seed artist. Defaults follow the `<username>__e2e`
 * convention; pass explicit values when a journey depends on the exact
 * format (`routes/internal/rtmp.ts` splits the stream key on `__`). */
export async function buildSeedChannelData(
  username: string,
  opts: { rtmpStreamKey?: string; liveSourcePass?: string } = {},
): Promise<SeedChannelData> {
  const rtmpStreamKey = opts.rtmpStreamKey ?? `${username}__e2e`
  const liveSourcePass = opts.liveSourcePass ?? `pass-${username}`
  return {
    slug: username,
    liveSourceMount: `/live/${username}`,
    liveSourcePass,
    liveSourcePassHash: await hashPassword(liveSourcePass),
    rtmpStreamKey,
    rtmpStreamKeyHash: await hashPassword(rtmpStreamKey),
    state: 'OFFLINE',
  }
}

/** Single-line JSON by default: the journeys parse the last stdout line. */
export function printResult(result: unknown, pretty = false): void {
  console.log(pretty ? JSON.stringify(result, null, 2) : JSON.stringify(result))
}

export interface Scenario {
  run: (args: string[]) => Promise<void>
}
