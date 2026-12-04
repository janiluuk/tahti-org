// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, expect, it } from 'vitest'
import {
  privateHlsPathFromUrl,
  privateHlsSlugFromPath,
  signPrivateHlsPath,
  signPrivateHlsUrl,
  stampPrivateHlsPlaylistBody,
  verifyPrivateHlsMount,
  verifyPrivateHlsPath,
} from './private-hls-signed-url.js'

const SECRET = 'test-private-hls-secret'
const PATH = '/yaniho/master.m3u8'
const NOW = 1_700_000_000

describe('private HLS signed URL', () => {
  it('round-trips a path signature', () => {
    const expires = NOW + 900
    const md5 = signPrivateHlsPath(PATH, SECRET, expires)
    expect(verifyPrivateHlsPath(PATH, SECRET, md5, expires, NOW)).toBe(true)
  })

  it('rejects an expired signature', () => {
    const expires = NOW - 1
    const md5 = signPrivateHlsPath(PATH, SECRET, expires)
    expect(verifyPrivateHlsPath(PATH, SECRET, md5, expires, NOW)).toBe(false)
  })

  it('rejects a tampered path', () => {
    const expires = NOW + 900
    const md5 = signPrivateHlsPath(PATH, SECRET, expires)
    expect(verifyPrivateHlsPath('/other/master.m3u8', SECRET, md5, expires, NOW)).toBe(false)
  })

  it('appends md5 and expires to a playlist URL', () => {
    const signed = signPrivateHlsUrl(
      'https://media.example/hls-live/yaniho/master.m3u8',
      SECRET,
      600,
      NOW * 1000,
    )
    const url = new URL(signed)
    const path = '/hls-live/yaniho/master.m3u8'
    expect(url.searchParams.get('expires')).toBe(String(NOW + 600))
    expect(url.searchParams.get('md5')).toBe(signPrivateHlsPath(path, SECRET, NOW + 600))
    expect(privateHlsPathFromUrl(signed)).toBe(path)
  })

  it('accepts a playlist signature on a sibling segment path', () => {
    const expires = NOW + 900
    const md5 = signPrivateHlsPath(PATH, SECRET, expires)
    expect(verifyPrivateHlsMount('/yaniho/seg-001.ts', SECRET, md5, expires, NOW)).toBe(true)
    expect(verifyPrivateHlsMount('/other/seg-001.ts', SECRET, md5, expires, NOW)).toBe(false)
  })

  it('reads the channel slug from stream and MinIO-style paths', () => {
    expect(privateHlsSlugFromPath('/yaniho/master.m3u8')).toBe('yaniho')
    expect(privateHlsSlugFromPath('/hls-live/yaniho/master.m3u8')).toBe('yaniho')
    expect(privateHlsSlugFromPath('/')).toBeNull()
  })

  it('stamps relative playlist lines with md5 and expires', () => {
    const stamped = stampPrivateHlsPlaylistBody(
      '#EXTM3U\n#EXTINF:4,\nseg-001.ts\nhttps://cdn.example/x.ts\n',
      'abc',
      1700000900,
    )
    expect(stamped).toContain('seg-001.ts?md5=abc&expires=1700000900')
    expect(stamped).toContain('https://cdn.example/x.ts?md5=abc&expires=1700000900')
    expect(stamped).toContain('#EXTINF:4,')
  })
})
