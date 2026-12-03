// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

// Resets the screenshots scenario's fresh-artist account to verified, no
// channel, no releases (tests/e2e/artist/fresh-artist-journey.mjs).

import { prisma } from '@tahti/db'
import { printResult, type Scenario } from './shared.js'

export const FRESH_EMAIL = 'screenshot-fresh@e2e.tahti.live'

export const resetFresh: Scenario = {
  async run() {
    const user = await prisma.user.findUnique({
      where: { email: FRESH_EMAIL },
      select: { id: true, channel: { select: { id: true } } },
    })
    if (!user) {
      printResult({ reset: false, reason: 'user missing — run the screenshots scenario first' })
      return
    }

    if (user.channel) {
      await prisma.download.deleteMany({ where: { channelId: user.channel.id } })
      await prisma.sound.deleteMany({ where: { channelId: user.channel.id } })
      await prisma.channel.delete({ where: { id: user.channel.id } })
    }
    await prisma.release.deleteMany({ where: { userId: user.id } })
    await prisma.collection.deleteMany({ where: { userId: user.id } })
    await prisma.stashFile.deleteMany({ where: { userId: user.id } })

    printResult({ reset: true, email: FRESH_EMAIL })
  },
}
