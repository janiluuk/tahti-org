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

| Option | Idea | Pros | Cons |
| --- | --- | --- | --- |
| A. Query-signed playlist + segment rewrite | API returns `?sig=&exp=` playlist URL; nginx `secure_link` (or equivalent) validates; playlist body rewrites segment URLs with the same sig | CDN-friendly; no app cookie on every segment | Playlist rewriter must stay in sync with segment naming; clock skew |
| B. Cookie after `GET /api/me/.../hls-ticket` | Auth endpoint sets HttpOnly cookie scoped to the media host; nginx checks cookie | Browser players send cookies automatically | Cross-host cookie (`media.` vs `api.`); mobile/embed players harder |
| C. Edge Worker validates JWT on every GET | Cloudflare (or similar) verifies a bearer/query JWT | Flexible claims (broadcast id, fan tier) | Extra hop; cold-start; ops for key rotation |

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
  signs when `PRIVATE_HLS_SIGNING_SECRET` is set
- [ ] Edge: nginx (or CDN) rejects unsigned PRIVATE paths; playlist rewriter
  stamps segment URLs with the same window
- [ ] One PRIVATE show plays in Go live preview with a signed playlist and
  rejects an unsigned GET
- [x] No change to PUBLIC stream URLs or cache keys (signing is owner-only,
  gated by env)

## nginx sketch (not deployed)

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

Until this location is live, setting `PRIVATE_HLS_SIGNING_SECRET` only changes
the query string the API returns; unsigned GETs still succeed at the edge.
