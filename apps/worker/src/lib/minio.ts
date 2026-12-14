// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import {
  S3Client,
  GetObjectCommand,
  PutObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { createWriteStream, createReadStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import type { Readable } from 'node:stream'
import { readSecret } from './read-secret.js'

const MINIO_ENDPOINT = process.env.MINIO_ENDPOINT ?? 'http://localhost:9000'
const MINIO_ACCESS_KEY = process.env.MINIO_ACCESS_KEY ?? 'tahti'
const MINIO_SECRET_KEY =
  readSecret('MINIO_SECRET_KEY', 'MINIO_SECRET_KEY_FILE') ?? 'tahti_dev_secret'
export const MINIO_BUCKET = process.env.MINIO_BUCKET ?? 'tahti'

export const s3 = new S3Client({
  endpoint: MINIO_ENDPOINT,
  region: 'auto',
  credentials: {
    accessKeyId: MINIO_ACCESS_KEY,
    secretAccessKey: MINIO_SECRET_KEY,
  },
  forcePathStyle: true,
})

const MINIO_PUBLIC_ENDPOINT = process.env.MINIO_PUBLIC_ENDPOINT ?? MINIO_ENDPOINT

const presigningS3 =
  MINIO_PUBLIC_ENDPOINT === MINIO_ENDPOINT
    ? s3
    : new S3Client({
        endpoint: MINIO_PUBLIC_ENDPOINT,
        region: 'auto',
        credentials: { accessKeyId: MINIO_ACCESS_KEY, secretAccessKey: MINIO_SECRET_KEY },
        forcePathStyle: true,
      })

/** A time-limited GET link Liquidsoap can fetch, signed for the public endpoint
 * the API's fallback playlists use too. */
export async function presignedGetUrl(key: string, expiresInSec = 3600): Promise<string> {
  return getSignedUrl(presigningS3, new GetObjectCommand({ Bucket: MINIO_BUCKET, Key: key }), {
    expiresIn: expiresInSec,
  })
}

export async function downloadToFile(key: string, destPath: string): Promise<void> {
  const command = new GetObjectCommand({ Bucket: MINIO_BUCKET, Key: key })
  const response = await s3.send(command)
  const stream = response.Body as Readable
  await pipeline(stream, createWriteStream(destPath))
}

export async function uploadFile(key: string, srcPath: string, contentType: string): Promise<void> {
  const body = createReadStream(srcPath)
  const command = new PutObjectCommand({
    Bucket: MINIO_BUCKET,
    Key: key,
    Body: body,
    ContentType: contentType,
  })
  await s3.send(command)
}

export async function uploadStream(
  key: string,
  body: Readable,
  contentType: string,
  contentLength?: number,
): Promise<void> {
  const command = new PutObjectCommand({
    Bucket: MINIO_BUCKET,
    Key: key,
    Body: body,
    ContentType: contentType,
    ...(contentLength !== undefined ? { ContentLength: contentLength } : {}),
  })
  await s3.send(command)
}

export async function deleteObject(key: string): Promise<void> {
  await s3.send(new DeleteObjectCommand({ Bucket: MINIO_BUCKET, Key: key }))
}

export async function objectByteSize(key: string): Promise<number | null> {
  try {
    const response = await s3.send(new HeadObjectCommand({ Bucket: MINIO_BUCKET, Key: key }))
    return response.ContentLength ?? null
  } catch {
    return null
  }
}

export interface ListedObject {
  key: string
  sizeBytes: number
  lastModified: Date
}

export async function* listObjects(prefix: string): AsyncGenerator<ListedObject> {
  let token: string | undefined
  do {
    const page = await s3.send(
      new ListObjectsV2Command({ Bucket: MINIO_BUCKET, Prefix: prefix, ContinuationToken: token }),
    )
    for (const item of page.Contents ?? []) {
      if (!item.Key) continue
      yield {
        key: item.Key,
        sizeBytes: item.Size ?? 0,
        lastModified: item.LastModified ?? new Date(0),
      }
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined
  } while (token)
}

export async function listAllObjects(prefix: string): Promise<ListedObject[]> {
  const objects: ListedObject[] = []
  for await (const object of listObjects(prefix)) objects.push(object)
  return objects
}

export async function getObjectBytes(key: string): Promise<Buffer> {
  const response = await s3.send(new GetObjectCommand({ Bucket: MINIO_BUCKET, Key: key }))
  return Buffer.from(await response.Body!.transformToByteArray())
}

export async function putObjectBytes(
  key: string,
  body: Buffer,
  contentType: string,
): Promise<void> {
  await s3.send(
    new PutObjectCommand({ Bucket: MINIO_BUCKET, Key: key, Body: body, ContentType: contentType }),
  )
}

/** True when the object is in storage, false when storage says it is not,
 * null when storage could not be asked (so a hiccup never reads as missing). */
export async function objectExists(key: string): Promise<boolean | null> {
  try {
    await s3.send(new HeadObjectCommand({ Bucket: MINIO_BUCKET, Key: key }))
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
