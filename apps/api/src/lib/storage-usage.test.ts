// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import {
  estimateR2MonthlyUsd,
  minioMetricsToken,
  parseMinioTargets,
  readMinioUsage,
  readR2Usage,
  summarizeMinioMetrics,
} from './storage-usage.js'

const CLUSTER = `# HELP minio_cluster_capacity_usable_total_bytes Total cluster usable storage capacity
minio_cluster_capacity_usable_total_bytes{server="127.0.0.1:9000"} 3000
minio_cluster_capacity_usable_free_bytes{server="127.0.0.1:9000"} 1000
minio_cluster_usage_total_bytes{server="127.0.0.1:9000"} 1900
minio_cluster_usage_object_total{server="127.0.0.1:9000"} 42
minio_s3_traffic_sent_bytes{server="127.0.0.1:9000"} 500
minio_s3_traffic_received_bytes{server="127.0.0.1:9000"} 200
minio_s3_requests_total{api="getobject",server="127.0.0.1:9000"} 7
minio_s3_requests_total{api="putobject",server="127.0.0.1:9000"} 3
minio_node_process_starttime_seconds{server="127.0.0.1:9000"} 1796000000
`
const BUCKET = `minio_bucket_usage_total_bytes{bucket="tahti",server="127.0.0.1:9000"} 1800
minio_bucket_usage_object_total{bucket="tahti",server="127.0.0.1:9000"} 40
minio_bucket_traffic_sent_bytes{bucket="tahti",server="127.0.0.1:9000"} 450
minio_bucket_usage_total_bytes{bucket="hls-live",server="127.0.0.1:9000"} 100
minio_bucket_usage_object_total{bucket="hls-live",server="127.0.0.1:9000"} 2
`

describe('summarizeMinioMetrics', () => {
  it('reads capacity, usage, traffic and per-bucket figures', () => {
    const usage = summarizeMinioMetrics('vimage', 'cdn.tahti.live', CLUSTER, BUCKET)
    expect(usage).toMatchObject({
      capacityBytes: 3000,
      freeBytes: 1000,
      usedBytes: 1900,
      objects: 42,
      sentBytes: 500,
      receivedBytes: 200,
      requests: 10,
      countingSince: new Date(1796000000 * 1000).toISOString(),
    })
    expect(usage.buckets.map((b) => [b.name, b.usedBytes, b.sentBytes])).toEqual([
      ['tahti', 1800, 450],
      ['hls-live', 100, null],
    ])
  })
})

describe('minioMetricsToken', () => {
  it('is an HS512 JWT for the access key signed with the secret', () => {
    const token = minioMetricsToken('tahti', 'secret', 1_000_000)
    const [header, payload, signature] = token.split('.')
    expect(JSON.parse(Buffer.from(payload!, 'base64url').toString())).toEqual({
      exp: 1300,
      sub: 'tahti',
      iss: 'prometheus',
    })
    expect(signature).toBe(
      createHmac('sha512', 'secret').update(`${header}.${payload}`).digest('base64url'),
    )
  })
})

describe('readMinioUsage', () => {
  it('reports an unreachable server instead of throwing', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('connect EHOSTUNREACH'))
    const usage = await readMinioUsage(
      { id: 'tahti-local', label: 'tahti.local', endpoint: 'http://192.168.2.107:9000' },
      { accessKey: 'a', secretKey: 'b' },
      fetchImpl as unknown as typeof fetch,
    )
    expect(usage).toMatchObject({
      reachable: false,
      error: 'connect EHOSTUNREACH',
      usedBytes: null,
    })
  })
})

describe('parseMinioTargets', () => {
  it('reads id=label=url entries', () => {
    expect(parseMinioTargets('tahti-local=tahti.local=http://192.168.2.107:9000, ,bad')).toEqual([
      { id: 'tahti-local', label: 'tahti.local', endpoint: 'http://192.168.2.107:9000' },
    ])
  })
})

describe('readR2Usage', () => {
  it('is unconfigured without an account id and token', async () => {
    const fetchImpl = vi.fn()
    const usage = await readR2Usage(
      { accountId: '', apiToken: '' },
      fetchImpl as unknown as typeof fetch,
    )
    expect(usage.configured).toBe(false)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('sums buckets, splits Class A and B per day and estimates the bill', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          viewer: {
            accounts: [
              {
                storage: [
                  {
                    max: { payloadSize: 20 * 1024 ** 3, objectCount: 5 },
                    dimensions: { bucketName: 'eu_user', date: '2026-12-06' },
                  },
                  {
                    max: { payloadSize: 1, objectCount: 1 },
                    dimensions: { bucketName: 'eu_user', date: '2026-12-05' },
                  },
                ],
                ops: [
                  {
                    sum: { requests: 4, responseObjectSize: 0 },
                    dimensions: {
                      actionType: 'PutObject',
                      bucketName: 'eu_user',
                      date: '2026-12-06',
                    },
                  },
                  {
                    sum: { requests: 6, responseObjectSize: 900 },
                    dimensions: {
                      actionType: 'GetObject',
                      bucketName: 'eu_user',
                      date: '2026-12-06',
                    },
                  },
                ],
              },
            ],
          },
        },
        errors: null,
      }),
    })
    const usage = await readR2Usage(
      { accountId: 'acc', apiToken: 'tok' },
      fetchImpl as unknown as typeof fetch,
      new Date('2026-12-06T12:00:00Z'),
    )
    expect(usage.usedBytes).toBe(20 * 1024 ** 3)
    expect(usage.buckets).toEqual([
      { name: 'user', usedBytes: 20 * 1024 ** 3, objects: 5, sentBytes: 900, receivedBytes: null },
    ])
    expect(usage.days).toEqual([
      { date: '2026-12-06', classARequests: 4, classBRequests: 6, servedBytes: 900 },
    ])
    expect(usage.estimatedMonthlyUsd).toBe(0.15)
  })

  it('reports a Cloudflare error message', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: null, errors: [{ message: 'not authorized for that account' }] }),
    })
    const usage = await readR2Usage(
      { accountId: 'acc', apiToken: 'tok' },
      fetchImpl as unknown as typeof fetch,
    )
    expect(usage.error).toBe('not authorized for that account')
  })
})

describe('estimateR2MonthlyUsd', () => {
  it('is free inside the free tier', () => {
    expect(estimateR2MonthlyUsd(5 * 1024 ** 3, 1000, 1000)).toBe(0)
  })
})
