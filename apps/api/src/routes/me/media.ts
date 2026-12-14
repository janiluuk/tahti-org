// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import type { FastifyPluginAsync } from 'fastify'
import { nanoid } from 'nanoid'
import {
  ImageUploadPrepareResponseSchema,
  ImageUploadPrepareSchema,
  UserMediaCompleteSchema,
  UserMediaFileListSchema,
  UserMediaFileSchema,
  UserMediaPurgeResultSchema,
  UserMediaUnusedSchema,
  openApiBody,
  openApiResponse,
  OkResponseSchema,
} from '@tahti/shared'
import { requireAuth } from '../../plugins/auth.js'
import { presignedPutUrl } from '../../lib/minio.js'
import { publicMediaUrl } from '../../lib/public-media-url.js'
import { findUsedMediaKeys } from '../../lib/user-media-usage.js'
import {
  deleteUserMediaObject,
  headUserMediaObject,
  listUserMediaObjects,
  planMediaContentDedupe,
  userMediaObjectExists,
  type StoredMediaObject,
} from '../../lib/user-media-store.js'
import { deleteImageRenditions, processStoredImage } from '../../lib/image-renditions.js'
import { handlerValidatedBody } from '../../lib/handler-validated-body.js'

const PRESIGN_TTL_SEC = 900

const CONTENT_TYPE_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
}

const contentTypeForKey = (key: string) =>
  CONTENT_TYPE_BY_EXT[key.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream'

function toMediaFile(
  object: StoredMediaObject,
  overrides?: { filename?: string; contentType?: string; sizeBytes?: number },
) {
  const url = publicMediaUrl(object.key)
  if (!url) return null
  return {
    id: object.key,
    filename: overrides?.filename ?? object.key.split('/').pop() ?? object.key,
    contentType: overrides?.contentType ?? contentTypeForKey(object.key),
    sizeBytes: overrides?.sizeBytes ?? object.sizeBytes,
    url,
    createdAt: object.lastModified.toISOString(),
  }
}

async function removeMediaObject(key: string): Promise<void> {
  await deleteUserMediaObject(key)
  await deleteImageRenditions(key)
}

/** Generic "my media" upload — backs `ImageUploadField`/`uploadUserMediaFile` on the
 * client, used wherever a feature needs an ad hoc image (radio widget cover art,
 * channel backdrops, stream overlay images) without its own dedicated attach
 * endpoint. No DB row: the object key itself is the identity, so the list below
 * reads the storage prefix (the original filename isn't kept; the key's last
 * segment stands in for it). Identical bytes reuse the existing object. */
const meMediaRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/me/media',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['channel'],
        description: "List the caller's generic media uploads, newest first",
        response: openApiResponse(UserMediaFileListSchema, 'UserMediaList'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const objects = await listUserMediaObjects(`media/${user.username}/`)
      const used = await findUsedMediaKeys(
        fastify.prisma,
        user.id,
        objects.map((object) => object.key),
      )
      const { keep, remove } = planMediaContentDedupe(objects, used)
      for (const object of remove) {
        await removeMediaObject(object.key)
      }
      const files = keep
        .sort((a, b) => b.lastModified.getTime() - a.lastModified.getTime())
        .flatMap((object) => {
          const file = toMediaFile(object)
          return file ? [file] : []
        })
      return reply.send({ files })
    },
  )

  fastify.post(
    '/api/me/media/prepare',
    {
      ...handlerValidatedBody,
      preHandler: requireAuth,
      schema: {
        body: openApiBody(ImageUploadPrepareSchema, 'ImageUploadPrepare'),
        tags: ['channel'],
        response: openApiResponse(ImageUploadPrepareResponseSchema, 'UserMediaPrepare'),
      },
    },
    async (request, reply) => {
      const parsed = ImageUploadPrepareSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }
      const user = request.sessionUser!

      const ext = parsed.data.filename.includes('.') ? parsed.data.filename.split('.').pop() : 'jpg'
      const uploadKey = `media/${user.username}/${nanoid(10)}.${ext}`
      const uploadUrl = await presignedPutUrl(uploadKey, parsed.data.contentType, PRESIGN_TTL_SEC)
      const expiresAt = new Date(Date.now() + PRESIGN_TTL_SEC * 1000).toISOString()

      return reply.send({ uploadKey, uploadUrl, expiresAt })
    },
  )

  fastify.post(
    '/api/me/media/complete',
    {
      ...handlerValidatedBody,
      preHandler: requireAuth,
      schema: {
        body: openApiBody(UserMediaCompleteSchema, 'UserMediaComplete'),
        tags: ['channel'],
        response: openApiResponse(UserMediaFileSchema, 'UserMediaComplete'),
      },
    },
    async (request, reply) => {
      const parsed = UserMediaCompleteSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid body' })
      }
      const user = request.sessionUser!

      const prefix = `media/${user.username}/`
      if (!parsed.data.uploadKey.startsWith(prefix)) {
        return reply.status(403).send({ error: 'Upload does not belong to this account' })
      }

      const image = await processStoredImage(parsed.data.uploadKey, request.log)
      if (!image.ok) return reply.status(image.status).send({ error: image.error })

      const head = await headUserMediaObject(parsed.data.uploadKey)
      if (!head) {
        return reply.status(404).send({ error: 'Upload not found in storage' })
      }

      // Same bytes as an existing Files entry: drop this upload and return the
      // survivor (prefer a key still in use, else the previous object).
      if (head.etag) {
        const siblings = (await listUserMediaObjects(prefix)).filter(
          (object) => object.key !== parsed.data.uploadKey && object.etag === head.etag,
        )
        if (siblings.length > 0) {
          const used = await findUsedMediaKeys(
            fastify.prisma,
            user.id,
            siblings.map((object) => object.key),
          )
          const survivor = [...siblings].sort((a, b) => {
            const aUsed = used.has(a.key) ? 1 : 0
            const bUsed = used.has(b.key) ? 1 : 0
            if (aUsed !== bUsed) return bUsed - aUsed
            return b.lastModified.getTime() - a.lastModified.getTime()
          })[0]!
          await removeMediaObject(parsed.data.uploadKey)
          for (const object of siblings) {
            if (object.key !== survivor.key) await removeMediaObject(object.key)
          }
          const file = toMediaFile(survivor, {
            filename: parsed.data.filename,
            contentType: parsed.data.contentType,
          })
          if (!file) {
            return reply.status(500).send({ error: 'Failed to resolve media URL' })
          }
          return reply.send(file)
        }
      }

      const url = publicMediaUrl(parsed.data.uploadKey)
      if (!url) {
        return reply.status(500).send({ error: 'Failed to resolve media URL' })
      }

      return reply.send({
        id: parsed.data.uploadKey,
        filename: parsed.data.filename,
        contentType: parsed.data.contentType,
        sizeBytes: parsed.data.sizeBytes,
        url,
        createdAt: new Date().toISOString(),
      })
    },
  )

  const unusedMedia = async (userId: string, username: string) => {
    const objects = await listUserMediaObjects(`media/${username}/`)
    const used = await findUsedMediaKeys(
      fastify.prisma,
      userId,
      objects.map((object) => object.key),
    )
    return objects.filter((object) => !used.has(object.key))
  }

  // GET /api/me/media/unused — uploads no row of yours points at any more
  fastify.get(
    '/api/me/media/unused',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['channel'],
        description:
          'Your generic media uploads that nothing you own (profile, channel, posts, releases, …) still uses',
        response: openApiResponse(UserMediaUnusedSchema, 'UserMediaUnused'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const unused = await unusedMedia(user.id, user.username)
      return reply.send({
        count: unused.length,
        totalBytes: unused.reduce((sum, object) => sum + object.sizeBytes, 0),
        ids: unused.map((object) => object.key),
      })
    },
  )

  // POST /api/me/media/purge-unused — delete every unused upload
  fastify.post(
    '/api/me/media/purge-unused',
    {
      preHandler: requireAuth,
      schema: {
        tags: ['channel'],
        description: 'Delete your generic media uploads that nothing you own still uses',
        response: openApiResponse(UserMediaPurgeResultSchema, 'UserMediaPurgeResult'),
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const unused = await unusedMedia(user.id, user.username)
      let deleted = 0
      let freedBytes = 0
      for (const object of unused) {
        await removeMediaObject(object.key)
        deleted += 1
        freedBytes += object.sizeBytes
      }
      return reply.send({ deleted, freedBytes })
    },
  )

  // DELETE /api/me/media/:id — `id` is the object key (URL-encoded, so it
  // carries its slashes), and must sit under the caller's own prefix.
  fastify.delete(
    '/api/me/media/:id',
    {
      preHandler: requireAuth,
      schema: {
        response: openApiResponse(OkResponseSchema, 'Ok'),
        tags: ['channel'],
        description: 'Delete one of your generic media uploads',
      },
    },
    async (request, reply) => {
      const user = request.sessionUser!
      const { id } = request.params as { id?: string }
      const key = id?.trim() ?? ''
      if (!key.startsWith(`media/${user.username}/`) || key.includes('..')) {
        return reply.status(403).send({ error: 'That file is not one of your uploads' })
      }
      if (!(await userMediaObjectExists(key))) {
        return reply.status(404).send({ error: 'File not found' })
      }
      await removeMediaObject(key)
      return reply.send({ ok: true as const })
    },
  )
}

export default meMediaRoutes
