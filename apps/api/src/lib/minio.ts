// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { config } from '../config.js'

export const s3 = new S3Client({
  endpoint: config.minio.endpoint,
  region: 'auto',
  credentials: {
    accessKeyId: config.minio.accessKey,
    secretAccessKey: config.minio.secretKey,
  },
  forcePathStyle: true,
})

// Presigned URLs are handed to browsers/listeners, so they must be signed against the
// publicly-reachable endpoint — not the internal one (e.g. docker-compose's `minio:9000`
// service name, unresolvable outside the network). Most deployments leave these equal;
// only local/dev stacks where MinIO sits behind an internal-only hostname need the split.
const presigningS3 =
  config.minio.publicEndpoint === config.minio.endpoint
    ? s3
    : new S3Client({
        endpoint: config.minio.publicEndpoint,
        region: 'auto',
        credentials: {
          accessKeyId: config.minio.accessKey,
          secretAccessKey: config.minio.secretKey,
        },
        forcePathStyle: true,
      })

export async function presignedPutUrl(
  key: string,
  contentType: string,
  expiresInSec = 900,
  contentLength?: number,
): Promise<string> {
  const command = new PutObjectCommand({
    Bucket: config.minio.bucket,
    Key: key,
    ContentType: contentType,
    // Baking the declared length into the signature makes S3/MinIO reject any PUT
    // whose actual Content-Length doesn't match — without this, a client can prepare
    // a small declared size and then stream an arbitrarily large body through the
    // same presigned URL.
    ...(contentLength != null ? { ContentLength: contentLength } : {}),
  })
  return getSignedUrl(presigningS3, command, { expiresIn: expiresInSec })
}

export async function presignedGetUrl(
  key: string,
  expiresInSec = 3600,
  /** Forces the browser to save the file instead of playing/rendering it inline —
   * only pass this for an actual "Download" action, never for a playback/preview
   * URL (the default, no Content-Disposition override, is correct there). */
  downloadFilename?: string,
): Promise<string> {
  const command = new GetObjectCommand({
    Bucket: config.minio.bucket,
    Key: key,
    ...(downloadFilename != null
      ? { ResponseContentDisposition: `attachment; filename="${downloadFilename}"` }
      : {}),
  })
  return getSignedUrl(presigningS3, command, { expiresIn: expiresInSec })
}

export async function getObjectStream(key: string): Promise<{
  body: NodeJS.ReadableStream
  contentType: string
  contentLength: number | undefined
}> {
  const res = await s3.send(
    new GetObjectCommand({
      Bucket: config.minio.bucket,
      Key: key,
    }),
  )
  if (!res.Body) throw new Error(`Object not found: ${key}`)
  return {
    body: res.Body as NodeJS.ReadableStream,
    contentType: res.ContentType ?? 'application/octet-stream',
    contentLength: res.ContentLength,
  }
}

/** Reads a whole small object into memory — only for objects known to be
 * capped at a small size (e.g. widget bundles), never for media files. */
export async function getObjectBuffer(key: string): Promise<Buffer> {
  const { body } = await getObjectStream(key)
  const chunks: Buffer[] = []
  for await (const chunk of body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

/** Ground-truth object size straight from storage — never trust a client-declared size. */
export async function headObjectSize(key: string): Promise<number | null> {
  try {
    const res = await s3.send(new HeadObjectCommand({ Bucket: config.minio.bucket, Key: key }))
    return res.ContentLength ?? null
  } catch {
    return null
  }
}

export async function putObjectText(key: string, body: string, contentType: string): Promise<void> {
  await s3.send(
    new PutObjectCommand({
      Bucket: config.minio.bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
    }),
  )
}

export async function putObjectBuffer(
  key: string,
  body: Buffer,
  contentType: string,
): Promise<void> {
  await s3.send(
    new PutObjectCommand({
      Bucket: config.minio.bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
    }),
  )
}

export async function deleteObject(key: string): Promise<void> {
  await s3.send(new DeleteObjectCommand({ Bucket: config.minio.bucket, Key: key }))
}

/** True when the object is in storage, false when storage says it is not,
 * null when storage could not be asked (so a hiccup never reads as missing). */
export async function objectExists(key: string): Promise<boolean | null> {
  try {
    await s3.send(new HeadObjectCommand({ Bucket: config.minio.bucket, Key: key }))
    return true
  } catch (err) {
    const meta = err as { name?: string; $metadata?: { httpStatusCode?: number } }
    if (
      meta.name === 'NotFound' ||
      meta.name === 'NoSuchKey' ||
      meta.$metadata?.httpStatusCode === 404
    ) {
      return false
    }
    return null
  }
}
