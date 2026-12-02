// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { ORIGINAL_MAX_EDGE, normalizeOriginal } from './originals.js'

const solid = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: 51, g: 102, b: 153 } } })

describe('normalizeOriginal', () => {
  it('caps the longest edge and reports the scale', async () => {
    const bytes = await solid(5000, 2500).jpeg().toBuffer()
    const out = await normalizeOriginal(bytes)
    expect(out).toMatchObject({
      contentType: 'image/jpeg',
      width: ORIGINAL_MAX_EDGE,
      height: 2048,
    })
    expect(out!.scale).toBeCloseTo(ORIGINAL_MAX_EDGE / 5000)
  })

  it('keeps a small image at its size', async () => {
    const out = await normalizeOriginal(await solid(300, 200).png().toBuffer())
    expect(out).toMatchObject({ contentType: 'image/png', width: 300, height: 200, scale: 1 })
  })

  it('turns a rotated photo upright and strips its metadata', async () => {
    const bytes = await solid(400, 200)
      .jpeg()
      .withMetadata({ orientation: 6, exif: { IFD0: { Copyright: 'someone' } } })
      .toBuffer()
    const out = await normalizeOriginal(bytes)
    expect(out).toMatchObject({ width: 200, height: 400, scale: 1 })
    const meta = await sharp(out!.body).metadata()
    expect(meta.exif).toBeUndefined()
    expect(meta.orientation).toBeUndefined()
  })

  it('skips formats the crop step does not handle', async () => {
    const gif = await solid(10, 10).gif().toBuffer()
    expect(await normalizeOriginal(gif)).toBeNull()
  })
})
