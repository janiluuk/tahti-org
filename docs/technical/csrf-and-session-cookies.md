# CSRF protection and host-only session cookies

Rollout knobs for cookie-session hardening. Parsed in `apps/api/src/config.ts`
(`parseCsrfMode`, `parseSessionCookieDomain`); wired through
`infra/docker-compose.stack.yml` and documented in `infra/stack.env.example`
(and `infra/stack.env.vimage.example` for the lab host).

Settled defaults (2026-12-03): the session cookie is **host-only** in
production, and CSRF goes `off → report → enforce` in that order.

## `CSRF_PROTECTION`

| Value     | Behaviour                                                                                                                                      |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `off`     | Default. No CSRF cookie, header, or check.                                                                                                     |
| `report`  | Issue the CSRF cookie / expect `X-CSRF-Token` on unsafe cookie-session writes; **log** failures (`CSRF token check failed`) without rejecting. |
| `enforce` | Same as report, but answer missing/invalid tokens with **403**.                                                                                |

Bearer tokens and API tokens are not cookie sessions and are not subject to
this check.

### Rollout playbook

1. **Ship the sender first.** Confirm the tahti-web build in production sends
   `X-CSRF-Token` on writes (the SPA reads the `tahti_csrf` cookie). Desktop and
   CLI use bearer tokens and need nothing.
2. **`report`.** Set `CSRF_PROTECTION=report` in `stack.env`, then
   `./scripts/stack-up.sh` (or redeploy the api). Users get a CSRF cookie at
   their next sign-in; sessions that started before the switch have none, so
   expect a burst of failures that fades as people sign in again.
3. **Watch for 7 days.** Query Loki for `CSRF token check failed`:

   ```logql
   sum by (path) (count_over_time({container="api"} |= "CSRF token check failed" [1h]))
   ```

   Group by `path` and user agent. Fix any real caller that still lacks the
   header (old cached SPA tabs, embeds, third-party scripts using cookies).

4. **Gate for `enforce`.** Go on when, for 72 consecutive hours, failures come
   only from sessions without a CSRF cookie or from known bots, and a fresh
   sign-in plus the Studio write journey pass in report mode.
5. **`enforce`.** Set `CSRF_PROTECTION=enforce`. Keep the Loki query open for
   the first day; any legitimate path in the results is a rollback signal.
6. **Rollback** at any step: set `CSRF_PROTECTION=report` (or remove the line)
   and redeploy. No data migration is involved.

## `SESSION_COOKIE_DOMAIN`

| Value                           | Behaviour                                                          |
| ------------------------------- | ------------------------------------------------------------------ |
| unset, `host` or empty          | **Default.** Host-only cookie (no `Domain` attribute).             |
| `.tahti.live` or `.example.org` | Explicit parent domain; the session follows users onto subdomains. |

The cookie is host-only everywhere, production included. A user signed in on
`tahti.live` signs in again on an artist's `<slug>.tahti.live` page. Set
`SESSION_COOKIE_DOMAIN=.tahti.live` only if that sharing is wanted again.

### Moving from the old shared cookie

Before 2026-12-03 production issued the cookie on `.tahti.live`. After the
switch, a stale shared cookie would sit next to the new host-only one and the
browser sends both. In production, when the cookie is host-only, the API
therefore also expires the `.tahti.live` session, CSRF and refresh cookies on
every sign-in and on logout (`apps/api/src/lib/legacy-cookies.ts`). Users who
never sign in or out keep working until their old cookie expires (30 days at
most) because the shared cookie is still sent to the API host.

```bash
#SESSION_COOKIE_DOMAIN=.tahti.live
```

Unit coverage: `apps/api/src/config-parsers.test.ts`,
`apps/api/src/lib/legacy-cookies.test.ts`.
