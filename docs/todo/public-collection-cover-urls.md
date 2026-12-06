# public-collection-cover-urls.md

**Status:** partial

## What

Public collection covers were presigned (`?X-Amz-…`): a new URL on every response, so browsers never reused them. Avatars and track art are plain public URLs.

`tahti/collections/` cannot be made anonymous-read (covers upload regardless of `isPublic`; a private collection's cover must not be fetchable by URL). So public covers get their own prefix.

## Shipped slice (behind `MINIO_PUBLIC_COLLECTION_COVERS=1`, default off)

- New cover uploads (`/api/me/collections/:slug/cover/*`) of a **public** collection go under `public-collection-covers/<user>/<slug>/`. Private collections keep `collections/…`.
- `resolveCollectionCover` / `resolveCollectionCoverUrl` return `publicMediaUrl(key)` (and a public `.w640.webp` copy URL) when: flag on, key under that prefix, and the row's `isPublic` is true. Everything else (legacy keys, private, `isPublic` not loaded, flag off) is presigned as before.
- `isPublic` is selected on the profile page and search collection reads; collection detail/list/set-membership already return it. Subscriptions, groups, link page, embed and smartlink still presign (unlisted/group visibility not proven public there).
- Infra: dev + stack compose grant anonymous-read on `tahti/public-collection-covers`; `scripts/init-minio-buckets.sh` too; `docker-stack.yml` and stack compose pass the env through.
- Worker image-rendition backfill and `ownsImageKey` know the new prefix.

## Deploy order

1. Run `init-minio-buckets.sh` (or the compose init) so `tahti/public-collection-covers` is anonymous-read.
2. Set `MINIO_PUBLIC_COLLECTION_COVERS=1` on api.

## Leftovers

- Existing covers (`collections/…`) stay presigned until migrated. Dry script:
  `pnpm --filter @tahti/api migrate:public-collection-covers -- --dry-run`
  (`--apply --limit N` copies + updates `coverKey`; groups that share a key need a follow-up).
- Group / subscriptions / link page / embed / smartlink now pass `isPublic` into
  `resolveCollectionCover*` (next-50j); they still presign legacy `collections/` keys.
- A collection flipped public → private keeps a publicly readable object under the public prefix (the API stops serving that URL and presigns instead, but the old URL still resolves).
