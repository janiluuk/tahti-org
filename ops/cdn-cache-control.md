# cdn.tahti.live Cache-Control (immutable hashed images)

Origin of the ask: the tahti-player perf audit found `cdn.tahti.live` sending no
`Cache-Control`, so browsers revalidate every avatar, cover and `.wNNN.webp`
rendition on each visit.

## Rule

Image objects on the CDN are content-addressed and never rewritten in place:

- originals carry a random id (`avatars/<user>/avatar-<nanoid>.png`),
- renditions are `<original key>.w256|w640|w1280.webp` (`packages/images`).

So every `.png`, `.jpg`, `.jpeg` and `.webp` response gets:

```
Cache-Control: public, max-age=31536000, immutable
```

Everything else on the host (waveforms, other keys overwritten in place) must
not get `immutable`; keep a short TTL (`public, max-age=86400`).

## Where it lives

- Repo: `infra/Caddyfile`, `cdn.tahti.live` block (matcher `@immutable_images`).
- Production on vimage: the public edge is **openresty**, whose config is not in
  this repo. Apply the same rule there by hand (below), then run the assert.

### openresty / nginx snippet (server `cdn.tahti.live`)

```nginx
location ~* \.(png|jpe?g|webp)$ {
    proxy_pass http://minio:9000;
    proxy_hide_header Cache-Control;
    add_header Cache-Control "public, max-age=31536000, immutable" always;
    add_header Access-Control-Allow-Origin "*" always;
    add_header Cross-Origin-Resource-Policy "cross-origin" always;
}
```

`add_header` in a `location` drops headers inherited from the `server` block, so
repeat CORS/CORP there. Reload: `openresty -t && openresty -s reload`.

## Assert

Pick a real hashed image (an avatar or release cover and one of its renditions),
then:

```bash
./scripts/assert-cdn-cache-control.sh \
  https://cdn.tahti.live/avatars/<user>/avatar-<id>.png \
  https://cdn.tahti.live/avatars/<user>/avatar-<id>.png.w640.webp
```

It `curl -sI`s each URL and exits 1 when the response is not 200, has no
`Cache-Control`, is not `public` and `immutable`, or has `max-age` under
`31536000`. Exit 2 means bad usage. `CDN_ASSET_URLS="url url"` works in place of
arguments (cron, `stack.env`). `--dry-run` prints what it would check.

Record the first passing run on production in the todo that tracks it, not here.

## Rollback

Remove the `location` (or the `@immutable_images` lines in the Caddyfile). Cached
copies stay in browsers for up to a year, which is harmless: the keys are hashed.
