# Private HLS signed GET — spike

**Status:** prototype in progress (option A)  
**Related:** `docs/todo/go-live-api.md`, player Next 30d
`private-hls-secure-link-prototype`, `docs/DECISIONS.md` 2026-12-04.

## Today

- Live HLS playlists and segments live on the public media host (nginx/CDN in
  front of the ingest/archive buckets). Knowing the URL is enough to play.
- `BroadcastVisibility.PRIVATE` only drops the show from public lists and
  payloads; the playlist URL is not gated.
- VOD / originals already use MinIO `presignedGetUrl` for owner and
  entitlement-checked downloads. Live HLS does not.

## Goal

A listener (or the owner previewing) can only fetch PRIVATE HLS if they hold a
short-lived signed URL or cookie the API minted after an auth/visibility check.

## Options

| Option                                       | Idea                                                                                                                                        | Pros                                         | Cons                                                                |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------- |
| A. Query-signed playlist + segment rewrite   | API returns `?sig=&exp=` playlist URL; nginx `secure_link` (or equivalent) validates; playlist body rewrites segment URLs with the same sig | CDN-friendly; no app cookie on every segment | Playlist rewriter must stay in sync with segment naming; clock skew |
| B. Cookie after `GET /api/me/.../hls-ticket` | Auth endpoint sets HttpOnly cookie scoped to the media host; nginx checks cookie                                                            | Browser players send cookies automatically   | Cross-host cookie (`media.` vs `api.`); mobile/embed players harder |
| C. Edge Worker validates JWT on every GET    | Cloudflare (or similar) verifies a bearer/query JWT                                                                                         | Flexible claims (broadcast id, fan tier)     | Extra hop; cold-start; ops for key rotation                         |

## Recommendation

Start with **A** for PRIVATE live only:

1. Mint a HMAC (`broadcastId`, `exp`, optional `userId`) in the API when the
   owner or an entitled viewer requests play URLs.
2. Point nginx (or the CDN) at `secure_link` / a tiny auth subrequest for
   `/live/{mount}/…` when the broadcast row is PRIVATE.
3. Keep PUBLIC / FAN_ONLY on the current open URLs so cache hit rates stay high.

VOD PRIVATE (if we ever ship non-public archive HLS) can reuse the same
signer; prefer MinIO presign for single-file downloads.

## Out of scope for a first cut

- DRM / Widevine
- Per-segment unique signatures that cannot be shared as a playlist
- Changing FAN_ONLY (session cookie on the API host is enough there today)

## Done when (implementation follow-up)

- [x] Spike decision recorded in `docs/DECISIONS.md` (2026-12-04)
- [x] API signer: `apps/api/src/lib/private-hls-signed-url.ts` (nginx
      `secure_link_md5` compatible `md5` + `expires`); owner channel payload
      and `/api/me/stream-settings` sign when `PRIVATE_HLS_SIGNING_SECRET` is set
- [x] Edge auth endpoint: `GET /internal/hls-auth` (Caddy `forward_auth`);
      PUBLIC open, PRIVATE requires valid `md5`+`expires` (playlist signature
      also covers sibling segments). Commented sketch in `infra/Caddyfile`.
- [x] Playlist stamp helper: `stampPrivateHlsPlaylistBody` (relative + absolute
      segment lines get `?md5=&expires=`)
- [x] Playlist body rewrite: `GET /internal/hls-playlist` (API proxy) reads
      the live playlist from the HLS bucket, checks it like `/internal/hls-auth`
      and stamps a signed playlist's segment lines; `no-store`. Only requests
      with `md5` reach it (Caddy `@signedPlaylist`), so PUBLIC playlists keep
      the direct MinIO path and its cache.
- [x] Edge config for the real proxy: production `stream.tahti.live` is
      Nginx Proxy Manager host 50 on pi4, not Caddy. Snippet
      `ops/npm/stream-private-hls.conf.template` (`auth_request` with a 5 s
      cache, signed playlists to `/internal/hls-playlist`), tested by
      `ops/npm/test-stream-private-hls.sh`; apply steps in `ops/npm/README.md`
- [ ] Edge on prod: apply the snippet to host 50, then set
      `PRIVATE_HLS_SIGNING_SECRET` on the API
- [ ] One PRIVATE show plays in Go live preview with a signed playlist and
      rejects an unsigned GET
- [x] No change to PUBLIC stream URLs or cache keys (signing is owner-only,
      gated by env)

## Edge sketch (not deployed)

Production serves HLS through Nginx Proxy Manager on pi4 (use
`ops/npm/`). The Caddy version below is kept for a Caddy-fronted stack.
Use `forward_auth` against the API (private network or `?secret=`):

```caddy
stream.tahti.live {
  forward_auth api:3000 {
    uri /internal/hls-auth?secret={env.INTERNAL_SECRET}
  }
  # Still required before enforce: rewrite *.m3u8 so relative segment lines
  # append the request's md5/expires query (verifyPrivateHlsMount accepts that).
  rewrite * /hls-live{uri}
  reverse_proxy minio:9000
}
```

nginx equivalent (if a site ever fronts HLS that way):

```nginx
# $secure_link_secret must match PRIVATE_HLS_SIGNING_SECRET
location /hls-live/ {
  secure_link $arg_md5,$arg_expires;
  secure_link_md5 "$secure_link_expires$uri $secure_link_secret";
  if ($secure_link = "") { return 403; }
  if ($secure_link = "0") { return 410; }
  # … proxy / alias to the live bucket …
}
```

Until `forward_auth` is live, setting `PRIVATE_HLS_SIGNING_SECRET` only changes
the query string the API returns; unsigned GETs still succeed at the edge.

## Enable checklist (ops — do not flip in this PR)

1. Confirm `PRIVATE_HLS_SIGNING_SECRET` and `INTERNAL_SECRET` match between
   api and the edge config that calls `/internal/hls-auth`.
2. Deploy API with signer + `/internal/hls-auth` (already in tree).
3. Add `forward_auth` on `stream.tahti.live` (Caddy sketch above) in a
   staging/preview host first.
4. Rewrite `*.m3u8` segment lines so relative URLs keep `md5`/`expires`.
5. Go live preview: one PRIVATE show plays with signed playlist; unsigned
   GET of the same mount returns 401/403.
6. Confirm PUBLIC mounts still answer without query signatures.
