// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { describe, it, expect, vi } from 'vitest'
import type { FastifyReply } from 'fastify'
import { csvEscape, csvRow, sendCsv, sendCsvText } from './csv.js'

function fakeReply() {
  const headers: Record<string, string> = {}
  let sent: string | undefined
  const reply = {
    header(name: string, value: string) {
      headers[name] = value
      return reply
    },
    send: vi.fn((body: string) => {
      sent = body
      return reply
    }),
  }
  return { reply: reply as unknown as FastifyReply, headers, body: () => sent }
}

describe('csv helpers', () => {
  it('csvEscape quotes fields with commas and newlines', () => {
    expect(csvEscape('plain')).toBe('plain')
    expect(csvEscape('a,b')).toBe('"a,b"')
    expect(csvEscape('say "hi"')).toBe('"say ""hi"""')
    expect(csvEscape('line\nbreak')).toBe('"line\nbreak"')
  })

  it('csvEscape keeps spreadsheet formulas from running', () => {
    expect(csvEscape('=HYPERLINK("http://x","y")')).toBe('"\'=HYPERLINK(""http://x"",""y"")"')
    expect(csvEscape('+1 call me')).toBe("'+1 call me")
    expect(csvEscape('@SUM(A1)')).toBe("'@SUM(A1)")
    expect(csvEscape('-cmd')).toBe("'-cmd")
    expect(csvEscape('\tTab')).toBe("'\tTab")
    expect(csvEscape('-12.5')).toBe('-12.5')
    expect(csvEscape('-3')).toBe('-3')
    expect(csvRow([-4, 'ok'])).toBe('-4,ok')
  })

  it('csvRow joins columns and handles nulls', () => {
    expect(csvRow(['a', 1, null, undefined])).toBe('a,1,,')
    expect(csvRow(['name', 'O"Brien, Jr.'])).toBe('name,"O""Brien, Jr."')
  })

  it('sendCsvText sets the download headers', () => {
    const { reply, headers, body } = fakeReply()
    sendCsvText(reply, 'a.csv', 'x,y')
    expect(headers['Content-Type']).toBe('text/csv; charset=utf-8')
    expect(headers['Content-Disposition']).toBe('attachment; filename="a.csv"')
    expect(body()).toBe('x,y')
  })

  it('sendCsv builds header and rows', () => {
    const { reply, body } = fakeReply()
    sendCsv(reply, 'b.csv', ['a', 'b'], [[1, 'x,y']])
    expect(body()).toBe('a,b\n1,"x,y"')
  })
})
