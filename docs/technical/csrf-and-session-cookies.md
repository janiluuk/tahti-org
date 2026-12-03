# CSRF protection and host-only session cookies

Rollout knobs for cookie-session hardening. Parsed in `apps/api/src/config.ts`
(`parseCsrfMode`, `parseSessionCookieDomain`); wired through
`infra/docker-compose.stack.yml` and documented in `infra/stack.env.example`
(and `infra/stack.env.vimage.example` for the lab host).

## `CSRF_PROTECTION`

| Value     | Behaviour                                                                                                                                      |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `off`     | Default. No CSRF cookie, header, or check.                                                                                                     |
| `report`  | Issue the CSRF cookie / expect `X-CSRF-Token` on unsafe cookie-session writes; **log** failures (`CSRF token check failed`) without rejecting. |
| `enforce` | Same as report, but answer missing/invalid tokens with **403**.                                                                                |

Turn on `enforce` only after every web build in use sends `X-CSRF-Token` and
`report` mode logs stay quiet. Bearer tokens and API tokens are not cookie
sessions and are not subject to this check.

Example for a staged rollout in `stack.env`:

```bash
#CSRF_PROTECTION=report
```

## `SESSION_COOKIE_DOMAIN`

| Value           | Behaviour                                                                     |
| --------------- | ----------------------------------------------------------------------------- |
| unset (prod)    | Cookie domain `.tahti.live` so app and `<slug>.tahti.live` share the session. |
| `host` or empty | Host-only cookie (no `Domain` attribute). Signs the user out on other hosts.  |
| `.example.org`  | Explicit parent domain.                                                       |

Outside production the cookie is host-only unless you set a domain. Use
`SESSION_COOKIE_DOMAIN=host` in production only when you intentionally do
**not** want the session to follow the user onto artist subdomain pages.

```bash
#SESSION_COOKIE_DOMAIN=host
```

Unit coverage: `apps/api/src/config-parsers.test.ts`.
