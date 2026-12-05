# cdn-cache-control.md

**Status:** partial

## What

`cdn.tahti.live` sent no `Cache-Control` (tahti-player perf audit). Hashed images (originals with a nanoid, `.wNNN.webp` renditions) are safe as `public, max-age=31536000, immutable`.

## Shipped on `feat/cdn-cache-control-assert`

- `infra/Caddyfile` `cdn.tahti.live`: immutable for `.png/.jpg/.jpeg/.webp`, one day for the rest.
- `scripts/assert-cdn-cache-control.sh` (curl -sI, fails on missing/not public/not immutable/max-age under a year) and `ops/cdn-cache-control.md` (openresty snippet, rollback), `stack.env.example` note.

## Left

- [ ] Apply the openresty snippet on vimage (that config is not in this repo) and run the assert against a real avatar and its `.w640.webp`; record the result here.
- [ ] Then tick the CDN Cache-Control item in `tahti-player/docs/todo/perf-ux-audit*` (no player edit made from this branch).
