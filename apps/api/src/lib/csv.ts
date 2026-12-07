// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyReply } from 'fastify'

const FORMULA_START = /^[=+\-@\t\r]/
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/

/** Spreadsheets run a cell that starts with = + - @ as a formula, so a
 * display name like `=HYPERLINK(...)` in a board export would execute.
 * Such text gets a leading apostrophe; plain numbers stay as they are. */
export function csvNeutralize(value: string): string {
  return FORMULA_START.test(value) && !PLAIN_NUMBER.test(value) ? `'${value}` : value
}

export function csvEscape(value: string): string {
  const safe = csvNeutralize(value)
  if (/[",\n\r]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`
  return safe
}

export function csvRow(cols: (string | number | null | undefined)[]): string {
  return cols
    .map((c) => {
      if (c == null) return ''
      return csvEscape(String(c))
    })
    .join(',')
}

/** Sends an already-built CSV body as a download. */
export function sendCsvText(reply: FastifyReply, filename: string, body: string) {
  return reply
    .header('Content-Type', 'text/csv; charset=utf-8')
    .header('Content-Disposition', `attachment; filename="${filename}"`)
    .send(body)
}

/** PLAT-024: consistent CSV download responses for admin/board exports. */
export function sendCsv(
  reply: FastifyReply,
  filename: string,
  header: (string | number)[],
  rows: (string | number | null | undefined)[][],
) {
  return sendCsvText(reply, filename, [csvRow(header), ...rows.map((r) => csvRow(r))].join('\n'))
}
