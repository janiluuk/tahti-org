# Nginx Proxy Manager snippets (pi4)

Public traffic for tahti.live reaches vimage through Nginx Proxy Manager on
pi4 (`nginx-proxy-manager-sqlite`). `infra/Caddyfile` is not on the request
path in production.

| File                               | Proxy host               | What it does                                                                       |
| ---------------------------------- | ------------------------ | ---------------------------------------------------------------------------------- |
| `stream-private-hls.conf.template` | 50 (`stream.tahti.live`) | PRIVATE live HLS gate (option A, `docs/technical/private-hls-signed-get-spike.md`) |
| `test-stream-private-hls.sh`       | none                     | Runs the snippet in a throwaway nginx against stub MinIO and API servers           |

## stream.tahti.live private HLS

Every request asks the API's `GET /internal/hls-auth` through `auth_request`.
The answer is cached for 5 s per stream directory and query string (403 for
2 s), so a listener costs the API about one check per playlist refresh, not
one per segment. A playlist request carrying `md5` goes to
`GET /internal/hls-playlist`, which checks it and stamps the segment lines
with the same signature. Unsigned playlists and segments keep the direct
MinIO path.

NPM reaches the API over the home LAN, which the API does not trust by
address (SEC-014), so the snippet sends `Authorization: Bearer
<INTERNAL_SECRET>`. Without `PRIVATE_HLS_SIGNING_SECRET` on the API every
check answers 200, so the snippet can go in before signing is switched on.

Apply:

1. `bash ops/npm/test-stream-private-hls.sh` (needs Docker).
2. Render the template with `__API__=192.168.2.100:15011`,
   `__MINIO__=192.168.2.100:19000` and the API's `INTERNAL_SECRET`, without
   printing the secret.
3. On pi4, back up `/data/database.sqlite` and
   `/data/nginx/proxy_host/50.conf`, put the rendered text into proxy host
   50's `advanced_config` and into `50.conf` before `location /`, then
   `nginx -t` and `nginx -s reload`.
4. Check a PUBLIC stream still plays and `proxy-host-50_error.log` stays
   quiet.
5. Set `PRIVATE_HLS_SIGNING_SECRET` in `/srv/tahti/infra/stack.env` and
   recreate the api container. A PRIVATE show must then play in Go live
   preview with a signed playlist and refuse an unsigned GET.

Roll back by restoring the two backups and reloading nginx, and by removing
`PRIVATE_HLS_SIGNING_SECRET`.
