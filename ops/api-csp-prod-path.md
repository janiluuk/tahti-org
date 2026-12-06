# Why `api.tahti.live` skips the Caddy CSP

**Checked:** 2026-12-06 (Next 50e `api-csp-prod-path-trace`).

## Finding

Production TLS for `api.tahti.live` terminates at **openresty**, not at the
stack `caddy` service that owns [`infra/Caddyfile`](../infra/Caddyfile).

Live evidence:

```bash
curl -sI https://api.tahti.live/api/v1/channels | grep -iE 'server|content-security'
# server: openresty
# (no Content-Security-Policy / Report-Only header)
```

Same for `/`, `/api`, and `/docs` (401 on `/docs` without basic auth): `server:
openresty`, no CSP.

The Caddyfile **does** define the intended policy:

- Report-only CSP on HTML docs (`/`, `/api`, `/docs`)
- Enforced `default-src 'none'` on other API paths
- `/internal/*` → 403

Those headers never reach the browser on the production host because the
request never hits that Caddy site block.

## What still applies

- Fastify itself does not set CSP (no helmet / CSP plugin).
- Lab / Swarm stacks that route `api.tahti.live` through the repo Caddyfile
  still get the headers.
- JSON CORS stays in the API (`apps/api/src/plugins/cors.ts`).

## Fix options (ops)

1. **Preferred for vimage:** add the same CSP rules to the openresty
   `server_name api.tahti.live` block (mirror the Caddyfile matchers). Openresty
   config lives on the host, not in this repo — same pattern as
   [`cdn-cache-control.md`](cdn-cache-control.md).
2. **Or** put Fastify `onSend` CSP on HTML doc routes only, and keep
   `default-src 'none'` for JSON via openresty / Caddy so API responses stay
   locked down even when the edge changes.
3. Update [`ARCHITECTURE.md`](ARCHITECTURE.md) when the live edge ownership is
   settled (Caddy in-stack vs openresty in front).

## Done when

`curl -sI https://api.tahti.live/api/v1/channels` shows
`Content-Security-Policy: default-src 'none'; …`, and `/` / `/api` show
Report-Only CSP.
