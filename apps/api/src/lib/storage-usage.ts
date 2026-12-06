// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { createHmac } from 'node:crypto'
import type { MinioBackendUsage, R2Usage } from '@tahti/shared'

type Sample = { name: string; labels: Record<string, string>; value: number }

export function parsePrometheusText(text: string): Sample[] {
  const samples: Sample[] = []
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue
    const match = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{([^}]*)\})?\s+(\S+)/.exec(line)
    if (!match) continue
    const labels: Record<string, string> = {}
    for (const pair of (match[3] ?? '').matchAll(/(\w+)="((?:[^"\\]|\\.)*)"/g)) {
      labels[pair[1]!] = pair[2]!
    }
    const value = Number(match[4])
    if (Number.isFinite(value)) samples.push({ name: match[1]!, labels, value })
  }
  return samples
}

function sum(
  samples: Sample[],
  name: string,
  filter?: (labels: Record<string, string>) => boolean,
) {
  const matching = samples.filter((s) => s.name === name && (!filter || filter(s.labels)))
  return matching.length ? matching.reduce((total, s) => total + s.value, 0) : null
}

function base64url(input: Buffer | string) {
  return Buffer.from(input).toString('base64url')
}

/** The bearer token `mc admin prometheus generate` would print: HS512 over
 * the access key, signed with the secret key. */
export function minioMetricsToken(accessKey: string, secretKey: string, now = Date.now()) {
  const header = base64url(JSON.stringify({ alg: 'HS512', typ: 'JWT' }))
  const payload = base64url(
    JSON.stringify({ exp: Math.floor(now / 1000) + 300, sub: accessKey, iss: 'prometheus' }),
  )
  const signature = createHmac('sha512', secretKey).update(`${header}.${payload}`).digest()
  return `${header}.${payload}.${base64url(signature)}`
}

export function summarizeMinioMetrics(
  id: string,
  label: string,
  cluster: string,
  bucket: string,
): MinioBackendUsage {
  const c = parsePrometheusText(cluster)
  const b = parsePrometheusText(bucket)
  const bucketNames = [
    ...new Set(
      b
        .filter((s) => s.name === 'minio_bucket_usage_total_bytes')
        .map((s) => s.labels.bucket ?? ''),
    ),
  ].filter(Boolean)
  const started = c
    .filter((s) => s.name === 'minio_node_process_starttime_seconds')
    .reduce<number | null>((min, s) => (min === null || s.value < min ? s.value : min), null)
  return {
    id,
    label,
    reachable: true,
    error: null,
    capacityBytes: sum(c, 'minio_cluster_capacity_usable_total_bytes'),
    freeBytes: sum(c, 'minio_cluster_capacity_usable_free_bytes'),
    usedBytes:
      sum(c, 'minio_cluster_usage_total_bytes') ?? sum(b, 'minio_bucket_usage_total_bytes'),
    objects:
      sum(c, 'minio_cluster_usage_object_total') ?? sum(b, 'minio_bucket_usage_object_total'),
    sentBytes: sum(c, 'minio_s3_traffic_sent_bytes'),
    receivedBytes: sum(c, 'minio_s3_traffic_received_bytes'),
    requests: sum(c, 'minio_s3_requests_total'),
    countingSince: started ? new Date(started * 1000).toISOString() : null,
    buckets: bucketNames
      .map((name) => {
        const only = (labels: Record<string, string>) => labels.bucket === name
        return {
          name,
          usedBytes: sum(b, 'minio_bucket_usage_total_bytes', only) ?? 0,
          objects: sum(b, 'minio_bucket_usage_object_total', only) ?? 0,
          sentBytes: sum(b, 'minio_bucket_traffic_sent_bytes', only),
          receivedBytes: sum(b, 'minio_bucket_traffic_received_bytes', only),
        }
      })
      .sort((x, y) => y.usedBytes - x.usedBytes),
  }
}

export type MinioTarget = { id: string; label: string; endpoint: string }

export async function readMinioUsage(
  target: MinioTarget,
  credentials: { accessKey: string; secretKey: string },
  fetchImpl: typeof fetch = fetch,
): Promise<MinioBackendUsage> {
  const headers = {
    Authorization: `Bearer ${minioMetricsToken(credentials.accessKey, credentials.secretKey)}`,
  }
  const base = target.endpoint.replace(/\/$/, '')
  try {
    const [cluster, bucket] = await Promise.all(
      ['cluster', 'bucket'].map(async (kind) => {
        const res = await fetchImpl(`${base}/minio/v2/metrics/${kind}`, {
          headers,
          signal: AbortSignal.timeout(4000),
        })
        if (!res.ok) throw new Error(`HTTP ${res.status} from ${kind} metrics`)
        return res.text()
      }),
    )
    return summarizeMinioMetrics(target.id, target.label, cluster!, bucket!)
  } catch (err) {
    return {
      id: target.id,
      label: target.label,
      reachable: false,
      error: err instanceof Error ? err.message : String(err),
      capacityBytes: null,
      freeBytes: null,
      usedBytes: null,
      objects: null,
      sentBytes: null,
      receivedBytes: null,
      requests: null,
      countingSince: null,
      buckets: [],
    }
  }
}

/** `id=Label=http://host:9000` entries, comma separated. */
export function parseMinioTargets(raw: string): MinioTarget[] {
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [id, label, ...rest] = entry.split('=')
      return { id: id ?? '', label: label ?? id ?? '', endpoint: rest.join('=') }
    })
    .filter((target) => target.id && target.endpoint)
}

const GB = 1024 ** 3

/** List prices (USD) after the free tier: storage $0.015/GB-month over 10 GB,
 * Class A $4.50 per million over 1M, Class B $0.36 per million over 10M;
 * egress is free. */
export function estimateR2MonthlyUsd(usedBytes: number, classA: number, classB: number) {
  const storage = Math.max(0, usedBytes / GB - 10) * 0.015
  const a = (Math.max(0, classA - 1_000_000) / 1_000_000) * 4.5
  const b = (Math.max(0, classB - 10_000_000) / 1_000_000) * 0.36
  return Math.round((storage + a + b) * 100) / 100
}

const CLASS_A = new Set([
  'ListBuckets',
  'PutBucket',
  'ListObjects',
  'PutObject',
  'CopyObject',
  'CompleteMultipartUpload',
  'CreateMultipartUpload',
  'UploadPart',
  'UploadPartCopy',
  'ListMultipartUploads',
  'ListParts',
  'PutBucketEncryption',
  'PutBucketCors',
  'PutBucketLifecycleConfiguration',
  'LifecycleStorageTierTransition',
])

const R2_QUERY = `query($a:String!,$s:Date!,$e:Date!,$st:Time!,$et:Time!){viewer{accounts(filter:{accountTag:$a}){
storage:r2StorageAdaptiveGroups(limit:100,filter:{date_geq:$s,date_leq:$e},orderBy:[date_DESC]){max{payloadSize objectCount} dimensions{bucketName date}}
ops:r2OperationsAdaptiveGroups(limit:10000,filter:{datetime_geq:$st,datetime_leq:$et}){sum{requests responseObjectSize} dimensions{actionType bucketName date}}}}}`

type R2Response = {
  data?: {
    viewer?: {
      accounts?: Array<{
        storage: Array<{
          max: { payloadSize: number; objectCount: number }
          dimensions: { bucketName: string; date: string }
        }>
        ops: Array<{
          sum: { requests: number; responseObjectSize: number }
          dimensions: { actionType: string; bucketName: string; date: string }
        }>
      }>
    }
  }
  errors?: Array<{ message: string }> | null
}

export async function readR2Usage(
  settings: { accountId: string; apiToken: string },
  fetchImpl: typeof fetch = fetch,
  now = new Date(),
): Promise<R2Usage> {
  const empty: R2Usage = {
    configured: Boolean(settings.accountId && settings.apiToken),
    error: null,
    usedBytes: null,
    objects: null,
    buckets: [],
    days: [],
    estimatedMonthlyUsd: null,
  }
  if (!empty.configured) return empty
  const day = (offset: number) => new Date(now.getTime() - offset * 86_400_000)
  try {
    const res = await fetchImpl('https://api.cloudflare.com/client/v4/graphql', {
      method: 'POST',
      headers: { Authorization: `Bearer ${settings.apiToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: R2_QUERY,
        variables: {
          a: settings.accountId,
          s: day(3).toISOString().slice(0, 10),
          e: now.toISOString().slice(0, 10),
          st: day(30).toISOString(),
          et: now.toISOString(),
        },
      }),
      signal: AbortSignal.timeout(8000),
    })
    const body = (await res.json()) as R2Response
    const account = body.data?.viewer?.accounts?.[0]
    if (!res.ok || body.errors?.length || !account) {
      throw new Error(body.errors?.[0]?.message ?? `HTTP ${res.status} from Cloudflare`)
    }
    const latest = new Map<string, { usedBytes: number; objects: number }>()
    for (const row of account.storage) {
      const name = row.dimensions.bucketName.replace(/^eu_/, '')
      if (!latest.has(name))
        latest.set(name, { usedBytes: row.max.payloadSize, objects: row.max.objectCount })
    }
    const byDay = new Map<
      string,
      { classARequests: number; classBRequests: number; servedBytes: number }
    >()
    const served = new Map<string, number>()
    let classA = 0
    let classB = 0
    for (const row of account.ops) {
      const entry = byDay.get(row.dimensions.date) ?? {
        classARequests: 0,
        classBRequests: 0,
        servedBytes: 0,
      }
      if (CLASS_A.has(row.dimensions.actionType)) {
        entry.classARequests += row.sum.requests
        classA += row.sum.requests
      } else {
        entry.classBRequests += row.sum.requests
        classB += row.sum.requests
      }
      entry.servedBytes += row.sum.responseObjectSize
      byDay.set(row.dimensions.date, entry)
      const bucketName = row.dimensions.bucketName.replace(/^eu_/, '')
      served.set(bucketName, (served.get(bucketName) ?? 0) + row.sum.responseObjectSize)
    }
    const buckets = [...latest.entries()]
      .map(([name, usage]) => ({
        name,
        ...usage,
        sentBytes: served.get(name) ?? 0,
        receivedBytes: null,
      }))
      .sort((x, y) => y.usedBytes - x.usedBytes)
    const usedBytes = buckets.reduce((total, b) => total + b.usedBytes, 0)
    return {
      ...empty,
      usedBytes,
      objects: buckets.reduce((total, b) => total + b.objects, 0),
      buckets,
      days: [...byDay.entries()]
        .map(([date, v]) => ({ date, ...v }))
        .sort((x, y) => x.date.localeCompare(y.date)),
      estimatedMonthlyUsd: estimateR2MonthlyUsd(usedBytes, classA, classB),
    }
  } catch (err) {
    return { ...empty, error: err instanceof Error ? err.message : String(err) }
  }
}
