// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import {
  MAX_IMAGE_BYTES,
  inspectImage,
  isRenditionKey,
  renderRenditions,
  renditionKey,
  renditionKeys,
} from './renditions.js'

const solid = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: 192, g: 80, b: 16 } } })

describe('rendition keys', () => {
  it('sit next to the original with a width suffix', () => {
    expect(renditionKey('avatars/me/a.jpg', 256)).toBe('avatars/me/a.jpg.w256.webp')
    expect(renditionKeys('x.png')).toEqual([
      'x.png.w256.webp',
      'x.png.w384.webp',
      'x.png.w640.webp',
      'x.png.w1280.webp',
    ])
  })

  it('are told apart from originals', () => {
    expect(isRenditionKey('media/me/a.jpg.w640.webp')).toBe(true)
    expect(isRenditionKey('media/me/a.webp')).toBe(false)
  })
})

describe('inspectImage', () => {
  it('reads format and size', async () => {
    const check = await inspectImage(await solid(300, 200).png().toBuffer())
    expect(check).toEqual({
      ok: true,
      format: 'png',
      width: 300,
      height: 200,
      animated: false,
      renderable: true,
    })
  })

  it('rejects bytes that are not an image', async () => {
    expect(await inspectImage(Buffer.from('<html>not an image</html>'))).toEqual({
      ok: false,
      reason: 'not-an-image',
    })
  })

  it('rejects files over the byte cap', async () => {
    expect(await inspectImage(Buffer.alloc(MAX_IMAGE_BYTES + 1))).toEqual({
      ok: false,
      reason: 'too-large',
    })
  })

  it('rejects a small file that declares a huge canvas', async () => {
    const bomb = await sharp({
      create: { width: 10_000, height: 10_000, channels: 3, background: { r: 0, g: 0, b: 0 } },
      limitInputPixels: false,
    })
      .png({ compressionLevel: 9 })
      .toBuffer()
    expect(bomb.length).toBeLessThan(1024 * 1024)
    expect(await inspectImage(bomb)).toEqual({ ok: false, reason: 'too-many-pixels' })
  })

  it('accepts SVG but does not render it', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"/>')
    const check = await inspectImage(svg)
    expect(check.ok && check.renderable).toBe(false)
  })
})

describe('renderRenditions', () => {
  it('writes WebP at every width without upscaling', async () => {
    const renditions = await renderRenditions(await solid(900, 300).jpeg().toBuffer(), {
      animated: false,
    })
    const sizes = await Promise.all(
      renditions.map(async ({ width, body }) => {
        const meta = await sharp(body).metadata()
        return [width, meta.format, meta.width, meta.height]
      }),
    )
    expect(sizes).toEqual([
      [256, 'webp', 256, 85],
      [384, 'webp', 384, 128],
      [640, 'webp', 640, 213],
      [1280, 'webp', 900, 300],
    ])
  })

  it('renders only the requested widths', async () => {
    const renditions = await renderRenditions(await solid(900, 300).jpeg().toBuffer(), {
      animated: false,
      widths: [384],
    })
    expect(renditions.map(({ width }) => width)).toEqual([384])
  })

  it('keeps animation', async () => {
    const frame = (background: { r: number; g: number; b: number }) =>
      sharp({ create: { width: 40, height: 80, channels: 3, background } })
        .png()
        .toBuffer()
    const animated = await sharp(
      [await frame({ r: 255, g: 255, b: 255 }), await frame({ r: 0, g: 0, b: 0 })],
      {
        join: { animated: true },
      },
    )
      .gif({ loop: 0 })
      .toBuffer()
    const check = await inspectImage(animated)
    expect(check).toMatchObject({ ok: true, animated: true, width: 40, height: 80 })
    const [first] = await renderRenditions(animated, { animated: true })
    const meta = await sharp(first!.body).metadata()
    expect([meta.format, meta.pages]).toEqual(['webp', 2])
  })
})
