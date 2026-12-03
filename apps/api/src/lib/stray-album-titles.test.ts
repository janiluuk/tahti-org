// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { prisma } from '@tahti/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cleanupUsersByEmailPrefix, createReadySound, createTestArtist } from '../test/helpers.js'
import { restoreAlbumTrackTitles } from './album-track-titles.js'
import {
  applyStrayTitleClean,
  describeStrayTitlePlan,
  planStrayTitleClean,
  rowsToRename,
  strayBackup,
} from './stray-album-titles.js'

const EMAIL_PREFIX = 'stray-titles-test-'
const USERNAME = 'straytitlesyaniho'
const OPTIONS = { includeDuplicates: false }

async function titleOf(id: string) {
  return (await prisma.sound.findUniqueOrThrow({ where: { id } })).title
}

describe('stray album-form titles', () => {
  let ids: { inAlbum: string; stray: string; second: string; plain: string }

  beforeAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, EMAIL_PREFIX)
    const artist = await createTestArtist(prisma, {
      email: `${EMAIL_PREFIX}artist@example.test`,
      username: USERNAME,
      displayName: 'Yaniho',
    })
    const channelId = artist.channel!.id
    const album = await prisma.collection.create({
      data: {
        userId: artist.id,
        slug: 'stray-titles-euphorizer',
        name: 'Euphorizer LP',
        style: 'ALBUM',
        trackSortMode: 'MANUAL',
      },
    })
    const inAlbum = await createReadySound(prisma, channelId, 'Hysterizer')
    await prisma.collectionItem.create({
      data: { collectionId: album.id, soundId: inAlbum.id, position: 1 },
    })
    const stray = await createReadySound(prisma, channelId, 'Yaniho - Euphorizer LP - 17 - Other')
    const second = await createReadySound(
      prisma,
      channelId,
      'Yaniho - Euphorizer LP - 17 - Hysterizer',
    )
    const plain = await createReadySound(prisma, channelId, 'Something else')
    ids = { inAlbum: inAlbum.id, stray: stray.id, second: second.id, plain: plain.id }
  })

  afterAll(async () => {
    await cleanupUsersByEmailPrefix(prisma, EMAIL_PREFIX)
  })

  it('plans only titles outside their album and marks duplicates', async () => {
    const plan = await planStrayTitleClean(prisma, USERNAME)
    const byId = new Map(plan.rows.map((row) => [row.soundId, row]))
    expect(byId.get(ids.stray)).toMatchObject({
      newTitle: 'Other',
      trackNumber: 17,
      duplicateOfSoundId: null,
    })
    expect(byId.get(ids.second)).toMatchObject({
      newTitle: 'Hysterizer',
      duplicateOfSoundId: ids.inAlbum,
    })
    expect(byId.has(ids.plain)).toBe(false)
    expect(rowsToRename(plan, OPTIONS).map((row) => row.soundId)).toEqual([ids.stray])
    expect(describeStrayTitlePlan(plan, OPTIONS).join('\n')).toContain('skipped')
  })

  it('renames, leaves edited titles alone, and restores from the backup', async () => {
    const plan = await planStrayTitleClean(prisma, USERNAME)
    const backup = strayBackup(plan, OPTIONS)

    await prisma.sound.update({ where: { id: ids.stray }, data: { title: 'Edited by artist' } })
    const stale = await applyStrayTitleClean(prisma, plan, OPTIONS)
    expect(stale.renamed).toEqual([])
    expect(stale.skipped).toHaveLength(1)
    expect(await titleOf(ids.stray)).toBe('Edited by artist')

    await prisma.sound.update({
      where: { id: ids.stray },
      data: { title: 'Yaniho - Euphorizer LP - 17 - Other' },
    })
    const done = await applyStrayTitleClean(prisma, plan, OPTIONS)
    expect(done.renamed).toEqual([ids.stray])
    expect(await titleOf(ids.stray)).toBe('Other')
    expect(await titleOf(ids.second)).toBe('Yaniho - Euphorizer LP - 17 - Hysterizer')
    expect((await planStrayTitleClean(prisma, USERNAME)).rows.map((r) => r.soundId)).toEqual([
      ids.second,
    ])

    await restoreAlbumTrackTitles(prisma, backup, { apply: true })
    expect(await titleOf(ids.stray)).toBe('Yaniho - Euphorizer LP - 17 - Other')
  })

  it('renames a duplicate only when asked to', async () => {
    const plan = await planStrayTitleClean(prisma, USERNAME)
    const result = await applyStrayTitleClean(prisma, plan, { includeDuplicates: true })
    expect(result.renamed.sort()).toEqual([ids.second, ids.stray].sort())
    expect(await titleOf(ids.second)).toBe('Hysterizer')
  })
})
